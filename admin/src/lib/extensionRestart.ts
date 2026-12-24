import { onBeforeUnmount } from 'vue';
import { http } from './api';

/** Wartet, bis eine neu angelegte Extension nach dem Neustart des Servers auftaucht (in der Entwicklung startet er von selbst neu) */
export function useRestartWatch(found: () => void) {
  let poll: ReturnType<typeof setInterval> | undefined;
  const stop = () => clearInterval(poll);
  onBeforeUnmount(stop);
  function watch(name: string) {
    stop();
    let tries = 0;
    poll = setInterval(async () => {
      const mine = poll;
      const list = await http.get<{ name: string }[]>('/api/admin/extensions').catch(() => null); // während des Neustarts schlägt das kurz fehl
      if (mine !== poll) return;
      if (list?.some((e) => e.name === name)) {
        stop();
        found();
      } else if (++tries > 40) stop();
    }, 1500);
  }
  return { watch, stop };
}
