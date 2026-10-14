import { createStep, StepResponse } from '@medusajs/framework/workflows-sdk'
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils'
import type { IPaymentModuleService } from '@medusajs/framework/types'

import { REDSYS_PROVIDER_ID, isAuthorized, type RedsysResponseParams } from '../../lib/redsys'
import type { RedsysSessionData } from '../../modules/redsys/service'

export interface RecordRedsysResultInput {
  /** Respuesta de Redsys YA verificada (firma correcta). */
  params: RedsysResponseParams
}

export interface RecordRedsysResultOutput {
  session_id: string
  cart_id: string | null
  authorized: boolean
}

/**
 * Apunta en la sesión de pago el resultado que ha devuelto Redsys, para que
 * `authorizePayment` del provider sepa si el cobro se ha hecho.
 *
 * Comprueba que la respuesta corresponde a esa sesión (mismo nº de pedido y
 * mismo importe) y no pisa un resultado "autorizado" ya apuntado: Redsys avisa
 * por dos vías (notificación y vuelta del cliente) y ambas pueden llegar.
 */
export const recordRedsysResultStep = createStep(
  'record-redsys-result',
  async (input: RecordRedsysResultInput, { container }) => {
    const { params } = input
    const sessionId = params.Ds_MerchantData
    if (!sessionId) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Respuesta de Redsys sin sesión de pago.')
    }

    const paymentService = container.resolve<IPaymentModuleService>(Modules.PAYMENT)
    const session = await paymentService
      .retrievePaymentSession(sessionId, {
        select: ['id', 'provider_id', 'data', 'amount', 'currency_code', 'payment_collection_id'],
      })
      .catch(() => null)

    if (!session) {
      // El cliente reinició el pago y esta sesión ya no existe. Si el cobro
      // se hizo, hay que revisarlo a mano en el portal de Redsys.
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Redsys: la sesión ${sessionId} ya no existe (pedido Redsys ${params.Ds_Order}, ` +
          `respuesta ${params.Ds_Response}). Revisar en el portal de Redsys.`,
      )
    }

    const data = (session.data ?? {}) as Partial<RedsysSessionData>
    if (
      session.provider_id !== REDSYS_PROVIDER_ID ||
      data.redsys_order !== params.Ds_Order ||
      data.amount_cents !== String(Number(params.Ds_Amount))
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Redsys: la respuesta (pedido ${params.Ds_Order}, importe ${params.Ds_Amount}) ` +
          `no coincide con la sesión ${sessionId}.`,
      )
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data: links } = await query.graph({
      entity: 'cart_payment_collection',
      fields: ['cart_id'],
      filters: { payment_collection_id: session.payment_collection_id },
    })
    const cartId = (links[0] as { cart_id?: string } | undefined)?.cart_id ?? null

    const authorized = isAuthorized(params.Ds_Response)
    const output: RecordRedsysResultOutput = { session_id: session.id, cart_id: cartId, authorized }

    // Ya autorizado: nada que cambiar (llega la segunda vía de aviso).
    if (data.redsys_status === 'authorized') {
      return new StepResponse({ ...output, authorized: true }, null)
    }

    const next: Partial<RedsysSessionData> = {
      ...data,
      redsys_status: authorized ? 'authorized' : 'denied',
      ds_response: params.Ds_Response,
      authorisation_code: params.Ds_AuthorisationCode?.trim() || undefined,
      card_brand: params.Ds_Card_Brand,
      card_country: params.Ds_Card_Country,
      processed_at: new Date().toISOString(),
    }

    await paymentService.updatePaymentSession({
      id: session.id,
      amount: session.amount,
      currency_code: session.currency_code,
      data: next,
    })

    return new StepResponse(output, {
      id: session.id,
      amount: session.amount,
      currency_code: session.currency_code,
      previous: data,
    })
  },
  async (compensation, { container }) => {
    if (!compensation) return
    const paymentService = container.resolve<IPaymentModuleService>(Modules.PAYMENT)
    await paymentService.updatePaymentSession({
      id: compensation.id,
      amount: compensation.amount,
      currency_code: compensation.currency_code,
      data: compensation.previous,
    })
  },
)
