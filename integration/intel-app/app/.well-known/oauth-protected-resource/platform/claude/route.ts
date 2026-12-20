import { platformEnabled, platformMetadata } from '@/app/lib/platform/adapter'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const GET=()=>platformEnabled()?platformMetadata('claude'):new Response(null,{status:404})
