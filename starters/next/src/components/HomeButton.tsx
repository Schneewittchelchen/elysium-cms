'use client';
import { useRouter } from 'next/navigation';

/** Knopf der Fehlerseite – zurück zur Startseite */
export default function HomeButton() {
  const router = useRouter();
  return (
    <button className="btn" onClick={() => router.push('/')}>
      Zur Startseite
    </button>
  );
}
