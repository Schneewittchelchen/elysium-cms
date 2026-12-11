import type { Metadata } from 'next';
import HomeButton from '@/components/HomeButton';

export const metadata: Metadata = { title: '404 – Seite nicht gefunden' };

/** Fehlerseite „nicht gefunden“ (HTTP 404) – ohne Kopf und Fuß, wie die Fehlerseite der anderen Vorlagen */
export default function NotFound() {
  return (
    <div className="error-page">
      {/* Next sendet die 404-Antwort mit leerem Rumpf und baut die Seite im Browser auf – der Titel muss dann mit */}
      <title>404 – Seite nicht gefunden</title>
      <p className="error-code">404</p>
      <h1>Diese Seite gibt es nicht.</h1>
      <HomeButton />
    </div>
  );
}
