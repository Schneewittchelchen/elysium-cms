/**
 * Elysium hieß früher „Mediend“: Gespeicherte Einstellungen im Browser (Sprache, Darstellung, Breiten …) lagen unter
 * „mediend:…“. Einmalig übernehmen, damit nach der Umbenennung nichts verloren geht. Muss vor allem anderen laufen.
 */
try {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith('mediend:')) continue;
    const renamed = `elysium:${key.slice('mediend:'.length)}`;
    const value = localStorage.getItem(key);
    if (localStorage.getItem(renamed) === null && value !== null) localStorage.setItem(renamed, value);
  }
} catch {
  /* ohne Speicher: nichts zu übernehmen */
}
