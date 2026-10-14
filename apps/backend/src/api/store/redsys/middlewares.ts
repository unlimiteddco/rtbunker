import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { z } from 'zod'

/**
 * Página de vuelta del pago con tarjeta: el storefront manda el carrito y, si
 * Redsys los ha añadido a la URL de vuelta, los parámetros firmados.
 */
export const RedsysStatusSchema = z.object({
  cart_id: z.string().min(1).max(100),
  Ds_SignatureVersion: z.string().max(50).optional(),
  Ds_MerchantParameters: z.string().max(10000).optional(),
  Ds_Signature: z.string().max(200).optional(),
})
export type RedsysStatusSchema = z.infer<typeof RedsysStatusSchema>

/** Validación manual: ver la nota en admin/price-tables/middlewares.ts. */
function validateRedsysStatusBody(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  const parsed = RedsysStatusSchema.strict().safeParse(req.body ?? {})
  if (!parsed.success) {
    return next(new MedusaError(MedusaError.Types.INVALID_DATA, 'Datos no válidos.'))
  }
  req.validatedBody = parsed.data
  next()
}

export const storeRedsysMiddlewares: MiddlewareRoute[] = [
  {
    matcher: '/store/redsys/status',
    method: 'POST',
    middlewares: [validateRedsysStatusBody],
  },
]
