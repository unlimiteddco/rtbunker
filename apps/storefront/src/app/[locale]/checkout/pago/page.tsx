import type { Metadata } from 'next'
import { setRequestLocale } from 'next-intl/server'

import { RedsysReturn } from '@/components/checkout/redsys-return'
import { getCurrentCartId } from '@/lib/cart'

export const metadata: Metadata = {
  title: 'Confirmando tu pago',
  robots: { index: false, follow: false },
}

interface PaymentReturnPageProps {
  params: Promise<{ locale: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

/**
 * Vuelta desde la pasarela de Redsys (URLOK / URLKO). Redsys añade a la URL
 * la respuesta firmada; se la pasamos al backend, que la verifica, y esperamos
 * a que el pedido esté creado.
 */
export default async function PaymentReturnPage({ params, searchParams }: PaymentReturnPageProps) {
  const { locale } = await params
  setRequestLocale(locale)
  const sp = await searchParams
  const cartId = await getCurrentCartId()

  return (
    <div className="container-page py-16">
      <RedsysReturn
        cartId={cartId}
        cancelled={one(sp.resultado) === 'ko'}
        signed={{
          Ds_SignatureVersion: one(sp.Ds_SignatureVersion),
          Ds_MerchantParameters: one(sp.Ds_MerchantParameters),
          Ds_Signature: one(sp.Ds_Signature),
        }}
      />
    </div>
  )
}
