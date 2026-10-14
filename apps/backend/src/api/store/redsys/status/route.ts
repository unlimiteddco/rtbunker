import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

import { getRedsysCartStatus, processRedsysResponse } from '../../../../lib/redsys-processing'
import type { RedsysStatusSchema } from '../middlewares'

/**
 * POST /store/redsys/status
 *
 * La consulta la página de vuelta del pago con tarjeta. Si trae la respuesta
 * firmada de Redsys, la procesa (por si la notificación no ha llegado) y
 * después devuelve el estado del carrito: `completed` (con `order_id`),
 * `denied` (con el motivo), `pending` (aún sin respuesta) o `error`.
 */
export async function POST(req: MedusaRequest<RedsysStatusSchema>, res: MedusaResponse) {
  const { cart_id, ...signed } = req.validatedBody

  if (signed.Ds_MerchantParameters && signed.Ds_Signature) {
    try {
      await processRedsysResponse(req.scope, signed)
    } catch (error) {
      req.scope
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(`[redsys] Vuelta del cliente no procesada: ${(error as Error)?.message ?? error}`)
    }
  }

  res.json(await getRedsysCartStatus(req.scope, cart_id))
}
