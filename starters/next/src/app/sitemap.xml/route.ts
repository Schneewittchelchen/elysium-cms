import { passThrough } from '@/elysium/server';

// Sitemap aus dem CMS durchreichen (mit der Domain dieses Frontends)
export const GET = () => passThrough('sitemap.xml', 'application/xml; charset=utf-8');
