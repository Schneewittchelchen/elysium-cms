'use client';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { submitForm, type FormField } from '@/elysium/core';
import { elysiumConfig } from '@/elysium/config';
import type { FormularData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';

type Data = FormularData & { fields?: FormField[]; submitLabel?: string | null; success?: string | null };

/**
 * Element „Formular“ (Extension „Formulare“). Die Felder stellt die Redaktion im Backend zusammen; abgeschickt wird
 * direkt an das CMS. Geprüft wird dort auf dem Server – Fehlermeldungen je Feld kommen von dort zurück.
 * Felder, Knopf und Meldung des gewählten Formulars liefert das CMS oben in den Daten des Elements mit.
 * elementId und lang reicht ElysiumElements herein: daran ordnet das CMS die Einsendung zu und antwortet in der
 * Sprache der Seite.
 */
export default function Formular({ data, fp = '', attrs, elementId, lang }: ElysiumElementProps<Data>) {
  const uid = useId();
  const fields = data.fields ?? [];
  const [values, setValues] = useState<(string | boolean)[]>(() => fields.map((f) => (f.type === 'checkbox' ? false : '')));
  /** Unsichtbares Feld gegen Spam: Menschen lassen es leer */
  const [website, setWebsite] = useState('');
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'failed'>('idle');
  const [message, setMessage] = useState('');
  const startedAt = useRef(0);
  useEffect(() => {
    startedAt.current = Date.now();
  }, []);

  function setValue(i: number, value: string | boolean) {
    setValues((prev) => {
      const next = [...prev];
      next[i] = value;
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'sending') return;
    // Verschachtelt (z. B. in Spalten) hat das Element keine eigene ID – dann kann das CMS die Einsendung nicht zuordnen
    if (elementId === undefined) {
      setMessage('Dieses Formular kann hier nicht abgeschickt werden – bitte direkt auf der Seite einfügen, nicht in Spalten.');
      setState('failed');
      return;
    }
    setState('sending');
    setErrors({});
    setMessage('');
    const result = await submitForm(elysiumConfig, elementId, { values, website, elapsedMs: Date.now() - startedAt.current, lang });
    setMessage(result.message);
    if (!result.ok) setErrors(result.fields);
    setState(result.ok ? 'done' : 'failed');
  }

  return (
    <section {...attrs} className="container form-block">
      <div className="form-intro">
        {data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}
        {data.intro && <p data-elysium-field={`${fp}intro`}>{data.intro}</p>}
      </div>

      {state === 'done' ? (
        <p className="form-done" role="status">
          {message}
        </p>
      ) : (
        <form className="form" noValidate onSubmit={submit}>
          {fields.map((field, i) => {
            const error = errors[i];
            const describedBy = error ? `${uid}-e${i}` : undefined;
            const required = field.required ? (
              <span className="req" aria-hidden="true">
                {' *'}
              </span>
            ) : null;
            const fieldClass = ['form-field', (field.type === 'textarea' || field.type === 'checkbox') && 'wide', error && 'invalid'].filter(Boolean).join(' ');
            return (
              <div key={field._uid ?? i} className={fieldClass}>
                {field.type === 'checkbox' ? (
                  <label className="form-check">
                    <input type="checkbox" checked={values[i] === true} onChange={(e) => setValue(i, e.target.checked)} aria-invalid={!!error} aria-describedby={describedBy} />
                    <span>
                      {field.label}
                      {required}
                    </span>
                  </label>
                ) : (
                  <>
                    <label htmlFor={`${uid}-f${i}`}>
                      {field.label}
                      {required}
                    </label>
                    {field.type === 'textarea' ? (
                      <textarea
                        id={`${uid}-f${i}`}
                        value={String(values[i] ?? '')}
                        onChange={(e) => setValue(i, e.target.value)}
                        rows={5}
                        required={!!field.required}
                        aria-invalid={!!error}
                        aria-describedby={describedBy}
                      />
                    ) : (
                      <input
                        id={`${uid}-f${i}`}
                        value={String(values[i] ?? '')}
                        onChange={(e) => setValue(i, e.target.value)}
                        type={field.type ?? 'text'}
                        autoComplete={field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : undefined}
                        required={!!field.required}
                        aria-invalid={!!error}
                        aria-describedby={describedBy}
                      />
                    )}
                  </>
                )}
                {error && (
                  <p id={`${uid}-e${i}`} className="form-error">
                    {error}
                  </p>
                )}
              </div>
            );
          })}

          {/* Für Menschen unsichtbar; Automaten füllen es aus und verraten sich damit */}
          <div className="form-trap" aria-hidden="true">
            <label htmlFor={`${uid}-w`}>Website</label>
            <input id={`${uid}-w`} value={website} onChange={(e) => setWebsite(e.target.value)} type="text" tabIndex={-1} autoComplete="off" />
          </div>

          <div className="form-foot wide">
            <button className="btn" type="submit" disabled={state === 'sending'}>
              {state === 'sending' ? 'Wird gesendet …' : data.submitLabel || 'Absenden'}
            </button>
            {state === 'failed' && message && (
              <p className="form-error" role="alert">
                {message}
              </p>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
