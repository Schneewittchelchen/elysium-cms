import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { applyHead } from '../elysium/head';

/**
 * Fehlerseite – ohne Kopf und Fuß, wie die Fehlerseite der anderen Vorlagen.
 * status 404: die Seite gibt es nicht · 503: das CMS ist gerade nicht erreichbar oder gestört.
 * Die Seite entsteht im Browser und kann deshalb keinen HTTP-Status senden; damit Suchmaschinen sie trotzdem
 * nicht aufnehmen, steht solange `noindex` im Kopf.
 */
export default function NotFound({ status = 404 }: { status?: 404 | 503 }) {
  const navigate = useNavigate();
  useEffect(() => applyHead({ title: status === 404 ? '404 – Seite nicht gefunden' : `${status} – Fehler`, robots: 'noindex' }), [status]);

  return (
    <div className="error-page">
      <p className="error-code">{status}</p>
      <h1>{status === 404 ? 'Diese Seite gibt es nicht.' : 'Etwas ist schiefgelaufen.'}</h1>
      <button className="btn" onClick={() => navigate('/')}>
        Zur Startseite
      </button>
    </div>
  );
}
