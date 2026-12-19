import { platformEnabled, platformMcp } from '@/app/lib/platform/adapter'
export const runtime='nodejs'
export const dynamic='force-dynamic'
const handle=(request:Request)=>platformEnabled()?platformMcp('chatgpt',request):new Response(null,{status:404})
export const GET=handle,POST=handle,DELETE=handle
