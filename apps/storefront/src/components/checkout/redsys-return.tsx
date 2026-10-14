'use client'

import { AlertCircle, Loader2, MessageCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Link, useRouter } from '@/i18n/routing'
import { resetCartCookie } from '@/lib/cart'
import { fetchRedsysStatus, type RedsysSignedParams } from '@/lib/redsys'

interface RedsysReturnProps {
  cartId: string | null
  /** Ha vuelto por la URL de "pago no completado". */
  cancelled: boolean
  signed: RedsysSignedParams
}

type View =
  | { kind: 'checking' }
  | { kind: 'denied'; message: string }
  | { kind: 'waiting' }
  | { kind: 'error'; message: string }

const POLL_MS = 2000
/** Unos 30 s esperando la confirmación del banco. */
const MAX_TRIES = 15
/** Si vuelve por "pago no completado", no hace falta esperar tanto. */
const MAX_TRIES_CANCELLED = 3

/**
 * Espera a que el backend confirme el pago con tarjeta y crea el pedido; en
 * cuanto existe, lleva al cliente a la página de pedido confirmado.
 */
export function RedsysReturn({ cartId, cancelled, signed }: RedsysReturnProps) {
  const router = useRouter()
  const [view, setView] = useState<View>({ kind: 'checking' })
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!cartId) {
      setView({ kind: 'waiting' })
      return
    }

    let cancelledEffect = false
    const maxTries = cancelled ? MAX_TRIES_CANCELLED : MAX_TRIES

    async function poll(attempt: number) {
      if (cancelledEffect || !cartId) return
      try {
        // Los parámetros firmados solo hace falta mandarlos la primera vez.
        const res = await fetchRedsysStatus(cartId, attempt === 0 ? signed : {})
        if (res.status === 'completed') {
          await resetCartCookie()
          router.replace(`/checkout/exito/${res.order_id}`)
          return
        }
        if (res.status === 'denied') {
          setView({ kind: 'denied', message: res.message })
          return
        }
        if (res.status === 'error') {
          setView({ kind: 'error', message: res.message })
          return
        }
      } catch {
        // error de red puntual: se reintenta
      }
      if (attempt + 1 >= maxTries) {
        setView(
          cancelled
            ? { kind: 'denied', message: 'El pago no se ha completado.' }
            : { kind: 'waiting' },
        )
        return
      }
      setTimeout(() => void poll(attempt + 1), POLL_MS)
    }

    void poll(0)
    return () => {
      cancelledEffect = true
    }
    // Solo al montar: los parámetros vienen de la URL de vuelta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (view.kind === 'checking') {
    return (
      <div className="mx-auto max-w-md text-center">
        <Loader2 className="mx-auto h-8 w-8 animate-spin text-rt-yellow" />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Confirmando tu pago…</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Estamos esperando la confirmación del banco. No cierres esta página.
        </p>
      </div>
    )
  }

  if (view.kind === 'denied') {
    return (
      <div className="mx-auto max-w-md text-center">
        <AlertCircle className="mx-auto h-8 w-8 text-destructive" />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">No se ha realizado el pago</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {view.message} No se te ha cobrado nada. Tu carrito sigue guardado: puedes intentarlo de
          nuevo o elegir otro método de pago.
        </p>
        <Button asChild className="mt-6">
          <Link href="/checkout">Volver al pago</Link>
        </Button>
      </div>
    )
  }

  return <PaymentPendingHelp message={view.kind === 'error' ? view.message : null} />
}

/** Sin confirmación todavía (o sin carrito en este navegador). */
function PaymentPendingHelp({ message }: { message: string | null }) {
  const number = process.env.NEXT_PUBLIC_WHATSAPP_NUMBER
  const href = number
    ? `https://wa.me/${number}?text=${encodeURIComponent('Hola RT Bunker, he pagado con tarjeta y no me aparece el pedido.')}`
    : null

  return (
    <div className="mx-auto max-w-md text-center">
      <AlertCircle className="mx-auto h-8 w-8 text-rt-yellow" />
      <h1 className="mt-4 text-2xl font-semibold tracking-tight">Aún no tenemos la confirmación</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {message ??
          'Si has completado el pago, en unos minutos recibirás el email de confirmación del pedido. Si no te llega, escríbenos y lo revisamos.'}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Button asChild variant="subtle">
          <Link href="/cuenta/pedidos">Ver mis pedidos</Link>
        </Button>
        {href ? (
          <Button asChild>
            <a href={href} target="_blank" rel="noopener noreferrer">
              <MessageCircle />
              Escríbenos por WhatsApp
            </a>
          </Button>
        ) : null}
      </div>
    </div>
  )
}
