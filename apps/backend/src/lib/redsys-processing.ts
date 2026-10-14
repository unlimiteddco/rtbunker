import type { MedusaContainer } from '@medusajs/framework/types'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { completeCartWorkflow } from '@medusajs/medusa/core-flows'

import { recordRedsysResultWorkflow } from '../workflows/record-redsys-result'
import type { RedsysSessionData } from '../modules/redsys/service'
import {
  REDSYS_PROVIDER_ID,
  denialMessage,
  getRedsysConfigFromEnv,
  verifyResponse,
  type SignedRequest,
} from './redsys'

/**
 * Lo común a las dos vías por las que Redsys comunica el resultado de un pago:
 *  - la notificación servidor a servidor (`POST /hooks/redsys`), y
 *  - la vuelta del cliente a la web con los parámetros firmados
 *    (`POST /store/redsys/status`), que cubre el caso de que la notificación
 *    no llegue (o llegue tarde).
 */

export type RedsysCartStatus =
  | { status: 'completed'; order_id: string }
  | { status: 'denied'; message: string }
  | { status: 'pending' }
  | { status: 'error'; message: string }

/**
 * Completar el carrito una sola vez aunque las dos vías lleguen a la vez.
 * El backend corre en un único proceso (MEDUSA_WORKER_MODE=shared), así que
 * basta con serializar por carrito en memoria.
 */
const completing = new Map<string, Promise<string>>()

async function findOrderId(container: MedusaContainer, cartId: string): Promise<string | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: 'order_cart',
    fields: ['order_id'],
    filters: { cart_id: cartId },
  })
  return (data[0] as { order_id?: string } | undefined)?.order_id ?? null
}

export function completeRedsysCart(container: MedusaContainer, cartId: string): Promise<string> {
  const running = completing.get(cartId)
  if (running) return running

  const job = (async () => {
    const existing = await findOrderId(container, cartId)
    if (existing) return existing
    const { result } = await completeCartWorkflow(container).run({ input: { id: cartId } })
    return result.id
  })().finally(() => completing.delete(cartId))

  completing.set(cartId, job)
  return job
}

/** Verifica una respuesta firmada de Redsys, la apunta y, si procede, crea el pedido. */
export async function processRedsysResponse(
  container: MedusaContainer,
  signed: Partial<SignedRequest>,
): Promise<{ cart_id: string | null; authorized: boolean; order_id: string | null }> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const config = getRedsysConfigFromEnv()
  if (!config) throw new Error('Redsys no está configurado en el backend.')

  const params = verifyResponse(config, signed)
  const { result } = await recordRedsysResultWorkflow(container).run({ input: { params } })

  if (!result.authorized || !result.cart_id) {
    logger.info(
      `[redsys] Pedido Redsys ${params.Ds_Order} no autorizado (Ds_Response ${params.Ds_Response}).`,
    )
    return { cart_id: result.cart_id, authorized: false, order_id: null }
  }

  try {
    const orderId = await completeRedsysCart(container, result.cart_id)
    logger.info(`[redsys] Pago ${params.Ds_Order} autorizado → pedido ${orderId}.`)
    return { cart_id: result.cart_id, authorized: true, order_id: orderId }
  } catch (error) {
    // Cobrado pero sin pedido: hay que mirarlo a mano.
    logger.error(
      `[redsys] COBRO SIN PEDIDO: pago ${params.Ds_Order} autorizado pero el carrito ` +
        `${result.cart_id} no se pudo completar. ${(error as Error)?.message ?? error}`,
    )
    throw error
  }
}

/** Estado del pago con tarjeta de un carrito, para la página de vuelta. */
export async function getRedsysCartStatus(
  container: MedusaContainer,
  cartId: string,
): Promise<RedsysCartStatus> {
  const orderId = await findOrderId(container, cartId)
  if (orderId) return { status: 'completed', order_id: orderId }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: 'cart',
    fields: [
      'id',
      'payment_collection.payment_sessions.provider_id',
      'payment_collection.payment_sessions.data',
      'payment_collection.payment_sessions.created_at',
    ],
    filters: { id: cartId },
  })
  type Session = { provider_id: string; data?: Partial<RedsysSessionData> | null; created_at: string }
  const sessions = ((data[0] as { payment_collection?: { payment_sessions?: Session[] } } | undefined)
    ?.payment_collection?.payment_sessions ?? [])
    .filter((s) => s.provider_id === REDSYS_PROVIDER_ID)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))

  const latest = sessions[0]?.data
  if (latest?.redsys_status === 'denied') {
    return { status: 'denied', message: denialMessage(latest.ds_response) }
  }
  if (latest?.redsys_status === 'authorized') {
    // Autorizado pero aún sin pedido: lo intentamos completar ahora.
    try {
      return { status: 'completed', order_id: await completeRedsysCart(container, cartId) }
    } catch {
      return {
        status: 'error',
        message:
          'El pago se ha cobrado pero no hemos podido registrar el pedido. Escríbenos y lo resolvemos enseguida.',
      }
    }
  }
  return { status: 'pending' }
}
