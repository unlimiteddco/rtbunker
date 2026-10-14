import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'

import { processRedsysResponse } from '../../../lib/redsys-processing'
import type { SignedRequest } from '../../../lib/redsys'

/**
 * POST /hooks/redsys — notificación "online" de Redsys (DS_MERCHANT_MERCHANTURL).
 *
 * Llega como formulario (`application/x-www-form-urlencoded`) con la respuesta
 * firmada. Se verifica la firma, se apunta el resultado en la sesión de pago
 * y, si el pago está autorizado, se crea el pedido. Así el pedido existe
 * aunque el cliente cierre el navegador antes de volver a la web.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const body = (req.body ?? {}) as Partial<SignedRequest>

  try {
    await processRedsysResponse(req.scope, body)
  } catch (error) {
    logger.error(`[redsys] Notificación no procesada: ${(error as Error)?.message ?? error}`)
    // 200 igualmente: Redsys no reintenta y no hay nada que pueda hacer distinto.
  }
  res.status(200).send('OK')
}
