// robots.txt aus dem CMS durchreichen (mit der Domain dieses Frontends)
export default defineEventHandler(async (event) => {
  const { elysiumUrl, elysiumEnv } = useRuntimeConfig(event).public;
  let txt: string;
  try {
    txt = await $fetch<string>(`${elysiumUrl.replace(/\/+$/, '')}/robots.txt`, { query: elysiumEnv ? { frontend: elysiumEnv } : {}, responseType: 'text' });
  } catch {
    // Das CMS ist nicht erreichbar oder liefert die Datei nicht – das ist kein Fehler dieser Website
    throw createError({ statusCode: 502, statusMessage: 'Das CMS hat die Datei nicht geliefert' });
  }
  setHeader(event, 'content-type', 'text/plain; charset=utf-8');
  return txt;
});
