import type { ExecArgs } from '@medusajs/framework/types'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import { updateProductsWorkflow } from '@medusajs/medusa/core-flows'
import { MeiliSearch } from 'meilisearch'

/**
 * Oculta (Borrador) o vuelve a publicar los productos con marcas registradas
 * (marcas de coches y nombres de marcas en parasoles, tapamatrículas y
 * banners). No borra nada: fotos, precios y pedidos se conservan.
 *
 * Uso (en producción el archivo compilado es .js):
 *   npx medusa exec ./src/scripts/marcas-borrador.js            → a Borrador
 *   npx medusa exec ./src/scripts/marcas-borrador.js publicar   → publicar de nuevo
 */
const HANDLES = [
  'pegatina-500-fiat',
  'pegatina-911-porsche',
  'pegatina-abarth',
  'pegatina-alpina-bmw',
  'pegatina-amg-mercedes',
  'pegatina-aros-audi',
  'pegatina-bmw-motorrad',
  'pegatina-calavera-volkswagen',
  'pegatina-civic-honda',
  'pegatina-eat-sleep-seat-2',
  'pegatina-eclipse-mitsubishi',
  'pegatina-emblema-ford',
  'pegatina-emblema-porsche',
  'pegatina-escorpion-abath',
  'pegatina-fiat',
  'pegatina-ford-mustang',
  'pegatina-ford-performance',
  'pegatina-formula-one-mercedes',
  'pegatina-gsi-opel',
  'pegatina-gtr-nissan',
  'pegatina-honda',
  'pegatina-impreza-subaru',
  'pegatina-john-cooper-works-mini',
  'pegatina-lagarto-audi',
  'pegatina-lagarto-quattro-audi',
  'pegatina-lancer-mitsubishi',
  'pegatina-leon-peugeot',
  'pegatina-letras-audi',
  'pegatina-letras-cupra',
  'pegatina-logo-abath',
  'pegatina-logo-alpina-bmw',
  'pegatina-logo-bmw',
  'pegatina-logo-cupra-2',
  'pegatina-logo-honda',
  'pegatina-logo-mazda',
  'pegatina-logo-mercedes',
  'pegatina-logo-mercedes-2',
  'pegatina-logo-mini',
  'pegatina-logo-mitsubishi',
  'pegatina-logo-nuevo-peugeot',
  'pegatina-logo-nuevo-renault',
  'pegatina-logo-opel',
  'pegatina-logo-peugeot',
  'pegatina-logo-r-2-volkswagen',
  'pegatina-logo-r-volkswagen',
  'pegatina-logo-renault',
  'pegatina-logo-rs-ford',
  'pegatina-logo-seat-fr-2',
  'pegatina-logo-st-ford',
  'pegatina-logo-subaru',
  'pegatina-logo-toyota',
  'pegatina-logo-volkswagen',
  'pegatina-m-bmw',
  'pegatina-mazda',
  'pegatina-mercedes-benz',
  'pegatina-miata-mazda',
  'pegatina-mitsubishi',
  'pegatina-mps-mazda',
  'pegatina-nismo-nissan',
  'pegatina-nissan',
  'pegatina-opel',
  'pegatina-peugeot',
  'pegatina-porsche-design',
  'pegatina-porsche-motorsport',
  'pegatina-quattro-audi',
  'pegatina-rs-renault',
  'pegatina-s-line-audi',
  'pegatina-seat-sport',
  'pegatina-silvia-nissan',
  'pegatina-skyline-nissan',
  'pegatina-sti-subaru',
  'pegatina-subaru',
  'pegatina-supra-silueta-toyota',
  'pegatina-supra-toyota',
  'pegatina-toyota',
  'pegatina-trd-toyota',
  'pegatina-volkswagen',
  'pegatina-vtec-honda',
  'pegatina-wrx-subaru',
  'parasol-toyotires',
  'parasol-speed-hunters-japan',
  'parasol-speed-hunters',
  'parasol-seat-sport',
  'parasol-renault-sport',
  'parasol-n-performance',
  'parasol-m-performance',
  'parasol-mitsubishi-motors',
  'parasol-gran-turismo',
  'parasol-ford-performance',
  'parasol-fake-taxi',
  'parasol-brazzers',
  'parasol-amg',
  'tapamatriculas-amg',
  'tapamatriculas-akrapovic',
  'tapamatriculas-renault-sport',
  'tapamatriculas-seat-sport',
  'tapamatriculas-n-performance',
  'tapamatriculas-cupra',
  'pegatina-rotiform',
  'pegatina-airliftperformance',
  'pegatina-vlkswgn',
]

export default async function marcasBorrador({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const publish = args?.[0] === 'publicar'
  const target = publish ? 'published' : 'draft'

  const { data } = await query.graph({
    entity: 'product',
    fields: ['id', 'handle', 'status'],
    filters: { handle: HANDLES },
  })
  const products = data as { id: string; handle: string; status: string }[]
  const toUpdate = products.filter((p) => p.status !== target)

  if (toUpdate.length) {
    await updateProductsWorkflow(container).run({
      input: { products: toUpdate.map((p) => ({ id: p.id, status: target })) },
    })
  }

  // El buscador no quita solo los productos que pasan a borrador; al publicar,
  // el subscriber de Meilisearch los vuelve a añadir.
  if (!publish && process.env.MEILISEARCH_HOST) {
    try {
      const client = new MeiliSearch({
        host: process.env.MEILISEARCH_HOST,
        apiKey: process.env.MEILISEARCH_API_KEY,
      })
      await client
        .index(process.env.MEILISEARCH_INDEX ?? 'products')
        .deleteDocuments(products.map((p) => p.id))
    } catch (error) {
      logger.warn(`[marcas] No se pudieron quitar del buscador: ${(error as Error)?.message ?? error}`)
    }
  }

  const missing = HANDLES.filter((h) => !products.some((p) => p.handle === h))
  logger.info(
    `[marcas] ${toUpdate.length} productos pasados a ${publish ? 'Publicado' : 'Borrador'} ` +
      `(${products.length - toUpdate.length} ya lo estaban; ${missing.length} no encontrados).`,
  )
}
