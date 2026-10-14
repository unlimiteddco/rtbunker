import { sdk } from '@/lib/medusa'

/**
 * Pago con tarjeta por Redsys (TPV Virtual de Laboral Kutxa). El backend firma
 * el formulario al crear la sesión de pago; el storefront solo lo envía a la
 * pasarela y, a la vuelta, consulta el estado.
 */
export const REDSYS_PROVIDER = 'pp_redsys_redsys'

/** Valor de `cart.metadata.payment_method` / `order.metadata.payment_method`. */
export const CARD_METHOD = 'card'

/** Lo que el provider guarda en `payment_session.data` (campos públicos). */
export interface RedsysSessionData {
  form_url: string
  Ds_SignatureVersion: string
  Ds_MerchantParameters: string
  Ds_Signature: string
}

export type RedsysSignedParams = Partial<
  Pick<RedsysSessionData, 'Ds_SignatureVersion' | 'Ds_MerchantParameters' | 'Ds_Signature'>
>

export type RedsysStatus =
  | { status: 'completed'; order_id: string }
  | { status: 'denied'; message: string }
  | { status: 'pending' }
  | { status: 'error'; message: string }

/** Estado del pago del carrito; si se pasan, el backend procesa antes los parámetros firmados. */
export function fetchRedsysStatus(cartId: string, signed: RedsysSignedParams = {}) {
  return sdk.client.fetch<RedsysStatus>('/store/redsys/status', {
    method: 'POST',
    body: { cart_id: cartId, ...signed },
  })
}

/** Lleva al cliente a la pasarela: Redsys exige un POST de formulario. */
export function submitToRedsys(data: RedsysSessionData) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = data.form_url
  form.style.display = 'none'
  for (const name of ['Ds_SignatureVersion', 'Ds_MerchantParameters', 'Ds_Signature'] as const) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = name
    input.value = data[name]
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
}
