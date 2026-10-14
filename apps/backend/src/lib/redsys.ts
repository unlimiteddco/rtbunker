import crypto from 'node:crypto'

import { BigNumber } from '@medusajs/framework/utils'

/**
 * Redsys (TPV Virtual de Laboral Kutxa) por redirección, firma HMAC_SHA256_V1.
 *
 * Funciones puras: firmar el formulario que lleva al cliente a la pasarela,
 * verificar las respuestas firmadas que devuelve Redsys (notificación al
 * backend y parámetros de vuelta a la web) y lanzar devoluciones por REST.
 *
 * Variables de entorno (backend):
 *  - REDSYS_MERCHANT_CODE  nº de comercio (FUC), p. ej. 058650243
 *  - REDSYS_TERMINAL       nº de terminal (por defecto 1)
 *  - REDSYS_SECRET_KEY     clave de firma (SHA-256) del portal de Redsys
 *  - REDSYS_ENVIRONMENT    `test` (sis-t.redsys.es) o `live` (sis.redsys.es)
 */

export type RedsysEnvironment = 'test' | 'live'

export type RedsysConfig = {
  merchant_code: string
  terminal: string
  secret_key: string
  environment: RedsysEnvironment
}

const HOSTS: Record<RedsysEnvironment, string> = {
  test: 'https://sis-t.redsys.es:25443',
  live: 'https://sis.redsys.es',
}

export const REDSYS_SIGNATURE_VERSION = 'HMAC_SHA256_V1'
/** Euro en ISO 4217 numérico, como lo pide Redsys. */
export const REDSYS_EUR = '978'

export const redsysPaymentUrl = (env: RedsysEnvironment) => `${HOSTS[env]}/sis/realizarPago`
export const redsysRestUrl = (env: RedsysEnvironment) => `${HOSTS[env]}/sis/rest/trataPeticionREST`

/**
 * Nº de pedido para Redsys: único por intento de pago, 12 caracteres, los 4
 * primeros numéricos. Redsys rechaza (SIS0051) un número ya usado, así que se
 * genera uno nuevo en cada sesión de pago.
 */
export function generateRedsysOrder(): string {
  const digits = String(Date.now()).slice(-8)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const tail = Array.from(crypto.randomBytes(4), (b) => alphabet[b % alphabet.length]).join('')
  return `${digits}${tail}`
}

/**
 * Importe de Medusa a euros. Puede llegar como número, string, BigNumber o
 * `raw_amount` ({ value, precision }): las devoluciones llegan así.
 */
export function toEuros(amount: unknown): number {
  try {
    return new BigNumber(amount as ConstructorParameters<typeof BigNumber>[0]).numeric
  } catch {
    return NaN
  }
}

/** 12.5 € → "1250" (Redsys trabaja en céntimos, sin decimales). */
export function toRedsysAmount(amount: unknown): string {
  const euros = toEuros(amount)
  if (!Number.isFinite(euros) || euros <= 0) {
    throw new Error(`Importe no válido para Redsys: ${String(amount)}`)
  }
  return String(Math.round(euros * 100))
}

/** Clave de la operación: 3DES-CBC del nº de pedido con la clave del comercio. */
function operationKey(secretKey: string, order: string): Buffer {
  const key = Buffer.from(secretKey, 'base64')
  const block = Buffer.alloc(Math.ceil(Buffer.byteLength(order) / 8) * 8)
  block.write(order)
  const cipher = crypto.createCipheriv('des-ede3-cbc', key, Buffer.alloc(8))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(block), cipher.final()])
}

function sign(secretKey: string, order: string, merchantParameters: string): string {
  return crypto
    .createHmac('sha256', operationKey(secretKey, order))
    .update(merchantParameters)
    .digest('base64')
}

/** Redsys firma sus respuestas en base64 "URL-safe"; normalizamos ambas. */
const normalizeB64 = (s: string) => s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')

export type SignedRequest = {
  Ds_SignatureVersion: string
  Ds_MerchantParameters: string
  Ds_Signature: string
}

/** Firma un juego de parámetros `DS_MERCHANT_*` (petición a Redsys). */
export function signRequest(
  config: RedsysConfig,
  params: Record<string, string>,
): SignedRequest {
  const order = params.DS_MERCHANT_ORDER
  const merchantParameters = Buffer.from(JSON.stringify(params)).toString('base64')
  return {
    Ds_SignatureVersion: REDSYS_SIGNATURE_VERSION,
    Ds_MerchantParameters: merchantParameters,
    Ds_Signature: sign(config.secret_key, order, merchantParameters),
  }
}

/** Parámetros `Ds_*` que devuelve Redsys en notificaciones y respuestas. */
export type RedsysResponseParams = {
  Ds_Order?: string
  Ds_Amount?: string
  Ds_Currency?: string
  Ds_Response?: string
  Ds_AuthorisationCode?: string
  Ds_MerchantCode?: string
  Ds_Terminal?: string
  Ds_TransactionType?: string
  Ds_MerchantData?: string
  Ds_Card_Brand?: string
  Ds_Card_Country?: string
  Ds_Date?: string
  Ds_Hour?: string
  [key: string]: string | undefined
}

/**
 * Comprueba la firma de una respuesta de Redsys y devuelve sus parámetros.
 * Lanza un error si la firma no cuadra o los datos no son de este comercio.
 */
export function verifyResponse(
  config: RedsysConfig,
  signed: Partial<SignedRequest>,
): RedsysResponseParams {
  const { Ds_SignatureVersion, Ds_MerchantParameters, Ds_Signature } = signed
  if (Ds_SignatureVersion !== REDSYS_SIGNATURE_VERSION || !Ds_MerchantParameters || !Ds_Signature) {
    throw new Error('Respuesta de Redsys incompleta o con versión de firma desconocida.')
  }

  let params: RedsysResponseParams
  try {
    params = JSON.parse(Buffer.from(normalizeB64(Ds_MerchantParameters), 'base64').toString('utf8'))
  } catch {
    throw new Error('No se pudieron leer los parámetros de Redsys.')
  }

  // Redsys devuelve los valores url-encoded (p. ej. Ds_Date "14%2F10%2F2026").
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string') {
      try {
        params[k] = decodeURIComponent(v)
      } catch {
        // valor sin codificar: se deja tal cual
      }
    }
  }

  const order = params.Ds_Order
  if (!order) throw new Error('Respuesta de Redsys sin número de pedido.')

  const expected = Buffer.from(normalizeB64(sign(config.secret_key, order, Ds_MerchantParameters)))
  const received = Buffer.from(normalizeB64(Ds_Signature))
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    throw new Error('La firma de Redsys no es válida.')
  }

  if (params.Ds_MerchantCode && params.Ds_MerchantCode !== config.merchant_code) {
    throw new Error('La respuesta de Redsys es de otro comercio.')
  }

  return params
}

/** Ds_Response 0000–0099 = operación autorizada. */
export function isAuthorized(dsResponse: string | undefined): boolean {
  const code = Number(dsResponse)
  return Number.isInteger(code) && code >= 0 && code <= 99
}

/** Ds_Response 0900 = devolución/confirmación aceptada. */
export const isRefundAccepted = (dsResponse: string | undefined) => Number(dsResponse) === 900

/** Motivos de denegación más habituales, en lenguaje de cliente. */
const DENIAL_MESSAGES: Record<string, string> = {
  '0101': 'La tarjeta está caducada.',
  '0102': 'El banco ha bloqueado temporalmente la tarjeta.',
  '0104': 'El banco no permite esta operación con la tarjeta.',
  '0106': 'Se han superado los intentos de PIN.',
  '0116': 'Saldo insuficiente.',
  '0118': 'La tarjeta no está registrada.',
  '0125': 'La tarjeta no es válida.',
  '0129': 'El código de seguridad (CVV) no es correcto.',
  '0180': 'La tarjeta no es válida para este pago.',
  '0184': 'No se pudo verificar la identidad del titular (3D Secure).',
  '0190': 'El banco ha denegado el pago sin dar motivo.',
  '0191': 'La fecha de caducidad no es correcta.',
  '0195': 'El banco exige autenticación reforzada; inténtalo de nuevo.',
  '9915': 'Pago cancelado.',
}

export function denialMessage(dsResponse: string | undefined): string {
  const code = String(dsResponse ?? '').padStart(4, '0')
  return DENIAL_MESSAGES[code] ?? 'El banco ha denegado el pago.'
}

/** Configuración desde variables de entorno; `null` si Redsys no está configurado. */
export function getRedsysConfigFromEnv(): RedsysConfig | null {
  const merchant_code = process.env.REDSYS_MERCHANT_CODE?.trim()
  const secret_key = process.env.REDSYS_SECRET_KEY?.trim()
  if (!merchant_code || !secret_key) return null
  return {
    merchant_code,
    secret_key,
    terminal: process.env.REDSYS_TERMINAL?.trim() || '1',
    environment: process.env.REDSYS_ENVIRONMENT === 'live' ? 'live' : 'test',
  }
}

/** `provider_id` del proveedor en Medusa (`pp_` + identifier + `_` + id). */
export const REDSYS_PROVIDER_ID = 'pp_redsys_redsys'

/** Valor de `cart/order.metadata.payment_method` para pagos con tarjeta. */
export const CARD_PAYMENT_METHOD = 'card'
