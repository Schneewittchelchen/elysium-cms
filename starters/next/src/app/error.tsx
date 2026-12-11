'use client';
import HomeButton from '@/components/HomeButton';

/**
 * Fehlerseite „Etwas ist schiefgelaufen.“ (HTTP 500) – z. B. wenn das CMS gerade nicht erreichbar ist.
 * Ohne Kopf und Fuß, wie die Fehlerseite der anderen Vorlagen. Next baut sie im Browser auf; Titel und `noindex`
 * stehen deshalb hier in der Komponente.
 */
export default function ErrorPage() {
  return (
    <div className="error-page">
      <title>500 – Fehler</title>
      <meta name="robots" content="noindex" />
      <p className="error-code">500</p>
      <h1>Etwas ist schiefgelaufen.</h1>
      <HomeButton />
    </div>
  );
}
