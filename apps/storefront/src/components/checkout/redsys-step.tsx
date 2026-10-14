'use client'

import type { HttpTypes } from '@medusajs/types'
import { CreditCard, Loader2, Lock } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { formatMoney } from '@/lib/format'
import { sdk } from '@/lib/medusa'
import { CARD_METHOD, REDSYS_PROVIDER, submitToRedsys, type RedsysSessionData } from '@/lib/redsys'

interface RedsysStepProps {
  cart: HttpTypes.StoreCart
  onBack: () => void
}

type Metadata = Record<string, unknown>

/**
 * Pago con tarjeta en la pasarela segura de Redsys (Laboral Kutxa).
 *
 * Al pulsar "Pagar" se crea la sesión de pago (el backend firma el formulario)
 * y se envía al cliente a Redsys. El pedido lo crea el backend cuando Redsys
 * confirma el cobro; el cliente vuelve a `/checkout/pago`, que espera esa
 * confirmación y le lleva a la página de pedido confirmado.
 */
export function RedsysStep({ cart, onBack }: RedsysStepProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const currency = cart.currency_code ?? 'eur'

  // Si vuelve con "Atrás" desde Redsys, el navegador restaura la página tal
  // cual (con el botón cargando): lo reactivamos.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false)
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  async function onPay() {
    setError(null)
    setPending(true)
    try {
      const metadata: Metadata = { ...((cart.metadata as Metadata | null | undefined) ?? {}) }
      const { cart: updated } = await sdk.store.cart.update(cart.id, {
        metadata: { ...metadata, payment_method: CARD_METHOD },
      })
      // Siempre una sesión nueva: Redsys no admite repetir nº de pedido.
      const { payment_collection } = await sdk.store.payment.initiatePaymentSession(updated, {
        provider_id: REDSYS_PROVIDER,
      })
      const session = payment_collection.payment_sessions?.find(
        (s) => s.provider_id === REDSYS_PROVIDER,
      )
      const data = session?.data as RedsysSessionData | undefined
      if (!data?.form_url || !data.Ds_MerchantParameters) {
        throw new Error('No se pudo preparar el pago con tarjeta.')
      }
      submitToRedsys(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error inesperado')
      setPending(false)
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-rt-yellow/40 bg-rt-yellow/5 p-4">
        <div className="flex items-start gap-3">
          <CreditCard className="mt-0.5 h-5 w-5 shrink-0 text-rt-yellow" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-rt-black">Tarjeta de crédito o débito</p>
            <p className="mt-1 text-sm text-rt-ink-700">
              Te llevamos a la pasarela segura de nuestro banco para pagar con Visa o Mastercard.
              Al terminar vuelves aquí con tu pedido confirmado.
            </p>
          </div>
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-rt-ink-500">
          <Lock className="h-3 w-3" />
          No vemos ni guardamos los datos de tu tarjeta.
        </p>
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onBack} disabled={pending}>
          Atrás
        </Button>
        <Button type="button" size="lg" className="flex-1" onClick={onPay} disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Abriendo la pasarela…
            </>
          ) : (
            `Pagar ${formatMoney(cart.total ?? 0, currency)}`
          )}
        </Button>
      </div>
    </div>
  )
}
