import { describe, expect, it } from 'vitest';
import { sanitizeRichText } from '../src/content/richtext';

const doc = (type: string, attrs?: Record<string, unknown>) => ({ type: 'doc', content: [{ type, ...(attrs ? { attrs } : {}), content: [{ type: 'text', text: 'Hallo' }] }] });

describe('Richtext: Ausrichtung', () => {
  it.each(['center', 'end'])('behält „%s“ bei Absätzen und Überschriften', (textAlign) => {
    expect(sanitizeRichText(doc('paragraph', { textAlign }))).toEqual(doc('paragraph', { textAlign }));
    expect(sanitizeRichText(doc('heading', { level: 3, textAlign }))).toEqual(doc('heading', { level: 3, textAlign }));
  });

  it.each([null, 'left', 'justify', 'center;color:red', ['center'], 1])('verwirft %j', (textAlign) => {
    expect(sanitizeRichText(doc('paragraph', { textAlign }))).toEqual(doc('paragraph'));
    expect(sanitizeRichText(doc('heading', { level: 2, textAlign }))).toEqual(doc('heading', { level: 2 }));
  });

  it('gibt es nur bei Absätzen und Überschriften', () => {
    expect(sanitizeRichText(doc('blockquote', { textAlign: 'center' }))).toEqual(doc('blockquote'));
  });
});
