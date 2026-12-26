import { describe, expect, it } from 'vitest';
import { mergeSaved } from '../../admin/src/lib/savedForm';

describe('Formular über einem gespeicherten Stand', () => {
  it('ein neuer Stand ersetzt nur, was niemand geändert hat', () => {
    const form = { titel: 'getippt', text: 'alt', liste: ['a'] };
    mergeSaved(form, { titel: 'alt', text: 'alt', liste: ['a'] }, { titel: 'neu', text: 'neu', liste: ['b'] });
    expect(form).toEqual({ titel: 'getippt', text: 'neu', liste: ['b'] });
  });
  it('nach dem Speichern gilt die Schreibweise des Servers, später Getipptes bleibt', () => {
    const form = { titel: ' a ', text: 'b weiter' };
    mergeSaved(form, { titel: ' a ', text: 'b' }, { titel: 'a', text: 'b' });
    expect(form).toEqual({ titel: 'a', text: 'b weiter' });
  });
});
