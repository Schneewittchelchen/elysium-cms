import { passThrough } from '@/elysium/server';

// robots.txt aus dem CMS durchreichen (mit der Domain dieses Frontends)
export const GET = () => passThrough('robots.txt', 'text/plain; charset=utf-8');
