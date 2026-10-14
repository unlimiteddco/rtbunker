import { AbstractPaymentProvider, MedusaError, PaymentSessionStatus } from '@medusajs/framework/utils'
import type { Logger } from '@medusajs/framework/types'
import type {
  CreatePaymentProviderSession,
  PaymentProviderError,
  PaymentProviderSessionResponse,
  ProviderWebhookPayload,
  UpdatePaymentProviderSession,
  WebhookActionResult,
} from '@medusajs/types'

import {
  REDSYS_EUR,
  generateRedsysOrder,
  isRefundAccepted,
  redsysPaymentUrl,
  redsysRestUrl,
  signRequest,
  toRedsysAmount,
  verifyResponse,
  type RedsysConfig,
  type RedsysEnvironment,
} from '../../lib/redsys'

/**
 * Provider de pago Redsys (TPV Virtual, pago con tarjeta por redirección).
 *
 * Flujo:
 *  1. `initiatePayment` genera un nº de pedido Redsys y el formulario firmado.
 *     Va en `session.data` (son datos públicos: la firma no revela la clave).
 *  2. El storefront envía ese formulario a la pasarela de Redsys y el cliente
 *     paga allí (3D Secure incluido).
 *  3. Redsys avisa al backend (`POST /hooks/redsys`) y devuelve al cliente a
 *     la web con la respuesta firmada (`POST /store/redsys/status`). Cualquiera
 *     de los dos verifica la firma, apunta el resultado en la sesión y, si está
 *     autorizado, completa el carrito (ver `src/lib/redsys-processing.ts`).
 *  4. `authorizePayment` solo da el pago por bueno si ese resultado verificado
 *     dice "autorizado". Es un cobro inmediato (tipo 0), así que devuelve
 *     `captured` y Medusa lo marca como cobrado.
 *
 * `provider_id` en Medusa = `pp_redsys_redsys`.
 */

type Options = {
  merchant_code: string
  terminal?: string
  secret_key: string
  environment?: RedsysEnvironment
  /** URL pública del backend (para la notificación de Redsys). */
  backend_url: string
  /** URL pública de la tienda con idioma, p. ej. https://rtbunker.com/es */
  storefront_url: string
  merchant_name?: string
}

type InjectedDependencies = {
  logger: Logger
}

export type RedsysSessionStatus = 'pending' | 'authorized' | 'denied'

/** Lo que guardamos en `payment_session.data` / `payment.data`. */
export type RedsysSessionData = {
  redsys_order: string
  amount_cents: string
  form_url: string
  Ds_SignatureVersion: string
  Ds_MerchantParameters: string
  Ds_Signature: string
  redsys_status: RedsysSessionStatus
  ds_response?: string
  authorisation_code?: string
  card_brand?: string
  card_country?: string
  processed_at?: string
  refunds?: { amount_cents: string; ds_response?: string; at: string }[]
}

class RedsysProviderService extends AbstractPaymentProvider<Options> {
  static override identifier = 'redsys'

  protected readonly options_: Options
  protected readonly config_: RedsysConfig
  protected readonly logger_: Logger

  static override validateOptions(options: Record<string, unknown>): void {
    for (const key of ['merchant_code', 'secret_key', 'backend_url', 'storefront_url']) {
      if (!options[key]) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `Redsys: falta \`${key}\` en las opciones del provider.`,
        )
      }
    }
  }

  constructor(container: InjectedDependencies, options: Options) {
    super(container, options)
    this.options_ = options
    this.logger_ = container.logger
    this.config_ = {
      merchant_code: options.merchant_code,
      terminal: options.terminal || '1',
      secret_key: options.secret_key,
      environment: options.environment === 'live' ? 'live' : 'test',
    }
  }

  async initiatePayment(
    input: CreatePaymentProviderSession,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse> {
    if (input.currency_code?.toLowerCase() !== 'eur') {
      return this.buildError('Redsys solo cobra en euros.', new Error(input.currency_code))
    }
    let amountCents: string
    try {
      amountCents = toRedsysAmount(input.amount)
    } catch (error) {
      return this.buildError('Importe no válido para Redsys.', error)
    }

    const sessionId = (input.context as { session_id?: string } | undefined)?.session_id
    const order = generateRedsysOrder()
    const storefront = this.options_.storefront_url.replace(/\/+$/, '')
    const backend = this.options_.backend_url.replace(/\/+$/, '')

    const signed = signRequest(this.config_, {
      DS_MERCHANT_AMOUNT: amountCents,
      DS_MERCHANT_ORDER: order,
      DS_MERCHANT_MERCHANTCODE: this.config_.merchant_code,
      DS_MERCHANT_CURRENCY: REDSYS_EUR,
      DS_MERCHANT_TRANSACTIONTYPE: '0',
      DS_MERCHANT_TERMINAL: this.config_.terminal,
      DS_MERCHANT_MERCHANTURL: `${backend}/hooks/redsys`,
      DS_MERCHANT_URLOK: `${storefront}/checkout/pago?resultado=ok`,
      DS_MERCHANT_URLKO: `${storefront}/checkout/pago?resultado=ko`,
      DS_MERCHANT_CONSUMERLANGUAGE: '001',
      DS_MERCHANT_MERCHANTNAME: this.options_.merchant_name ?? 'RT Bunker',
      DS_MERCHANT_PRODUCTDESCRIPTION: 'Pedido en RT Bunker',
      // Lo devuelve Redsys tal cual: así sabemos a qué sesión pertenece el pago.
      DS_MERCHANT_MERCHANTDATA: sessionId ?? '',
    })

    const data: RedsysSessionData = {
      redsys_order: order,
      amount_cents: amountCents,
      form_url: redsysPaymentUrl(this.config_.environment),
      ...signed,
      redsys_status: 'pending',
    }
    return { data }
  }

  /** Solo autoriza si el resultado verificado de Redsys es "autorizado". */
  async authorizePayment(
    paymentSessionData: Record<string, unknown>,
    _context: Record<string, unknown>,
  ): Promise<PaymentProviderError | { status: PaymentSessionStatus; data: Record<string, unknown> }> {
    const status = await this.getPaymentStatus(paymentSessionData)
    return { status, data: paymentSessionData }
  }

  /** Venta con cobro inmediato: no hay nada más que capturar en Redsys. */
  async capturePayment(
    paymentData: Record<string, unknown>,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse['data']> {
    return paymentData
  }

  /** Devolución (total o parcial) por la API REST de Redsys: operación tipo 3. */
  async refundPayment(
    paymentData: Record<string, unknown>,
    refundAmount: unknown,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse['data']> {
    const data = paymentData as Partial<RedsysSessionData>
    if (!data.redsys_order) {
      return this.buildError('Redsys: el pago no tiene nº de pedido.', new Error('missing_order'))
    }
    try {
      const amountCents = toRedsysAmount(refundAmount)
      const body = signRequest(this.config_, {
        DS_MERCHANT_AMOUNT: amountCents,
        DS_MERCHANT_ORDER: data.redsys_order,
        DS_MERCHANT_MERCHANTCODE: this.config_.merchant_code,
        DS_MERCHANT_CURRENCY: REDSYS_EUR,
        DS_MERCHANT_TRANSACTIONTYPE: '3',
        DS_MERCHANT_TERMINAL: this.config_.terminal,
      })
      const res = await fetch(redsysRestUrl(this.config_.environment), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = (await res.json()) as Record<string, string>
      if (json.errorCode) {
        throw new Error(`Redsys rechazó la devolución (${json.errorCode}).`)
      }
      const result = verifyResponse(this.config_, json)
      if (!isRefundAccepted(result.Ds_Response)) {
        throw new Error(`Redsys no aceptó la devolución (Ds_Response ${result.Ds_Response}).`)
      }
      return {
        ...paymentData,
        refunds: [
          ...(data.refunds ?? []),
          { amount_cents: amountCents, ds_response: result.Ds_Response, at: new Date().toISOString() },
        ],
      }
    } catch (error) {
      return this.buildError('No se pudo hacer la devolución en Redsys.', error)
    }
  }

  /** Un pago con tarjeta ya cobrado no se "cancela": se devuelve. */
  async cancelPayment(
    paymentData: Record<string, unknown>,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse['data']> {
    return paymentData
  }

  /** Una sesión sin pagar no existe en Redsys: no hay nada que borrar. */
  async deletePayment(
    paymentSessionData: Record<string, unknown>,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse['data']> {
    return paymentSessionData
  }

  async getPaymentStatus(paymentSessionData: Record<string, unknown>): Promise<PaymentSessionStatus> {
    switch ((paymentSessionData as Partial<RedsysSessionData>).redsys_status) {
      case 'authorized':
        return PaymentSessionStatus.CAPTURED
      case 'denied':
        return PaymentSessionStatus.ERROR
      default:
        return PaymentSessionStatus.PENDING
    }
  }

  async retrievePayment(
    paymentSessionData: Record<string, unknown>,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse['data']> {
    return paymentSessionData
  }

  /** Si cambia el importe hace falta otro nº de pedido y otra firma. */
  async updatePayment(
    input: UpdatePaymentProviderSession,
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse> {
    return this.initiatePayment({
      amount: input.amount,
      currency_code: input.currency_code,
      context: input.context,
    })
  }

  /**
   * La notificación de Redsys no pasa por `/hooks/payment/...` de Medusa: va a
   * `/hooks/redsys`, que antes de completar el carrito apunta el resultado en
   * la sesión (Medusa no le pasa los datos del webhook a `authorizePayment`).
   */
  async getWebhookActionAndData(
    _payload: ProviderWebhookPayload['payload'],
  ): Promise<WebhookActionResult> {
    return { action: 'not_supported' }
  }

  protected buildError(message: string, error: unknown): PaymentProviderError {
    const detail = error instanceof Error ? error.message : String(error)
    this.logger_.error(`${message} ${detail}`)
    return { error: message, code: 'unknown', detail }
  }
}

export default RedsysProviderService
