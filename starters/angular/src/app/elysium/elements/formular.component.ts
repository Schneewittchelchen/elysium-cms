import { Component, computed, inject, input, signal, type OnInit } from '@angular/core';
import { submitForm, type FormularElementData } from '../../../elysium/core';
import { ElysiumPageService } from '../page.service';
import { ElysiumRichText } from '../rich-text.component';

let nextId = 0;

/**
 * Element „Formular“ (Extension „Formulare“). Die Felder stellt die Redaktion im Backend zusammen; abgeschickt wird
 * direkt an das CMS. Geprüft wird dort auf dem Server – Fehlermeldungen je Feld kommen von dort zurück.
 * Felder, Knopf und Meldung des gewählten Formulars liefert das CMS oben in den Daten des Elements mit.
 * elementId: ID des Elements auf der Seite (setzt ElysiumElements) – verschachtelt gibt es keine.
 */
@Component({
  selector: 'section[elysium-formular]',
  imports: [ElysiumRichText],
  host: { class: 'container form-block' },
  template: `
    <div class="form-intro">
      @if (data().headline) {
        <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
      }
      @if (data().text) {
        <elysium-rich-text [doc]="data().text" [field]="fp() + 'text'" />
      } @else if (data().intro) {
        <p>{{ data().intro }}</p>
      }
    </div>

    @if (state() === 'done') {
      <p class="form-done" role="status">{{ message() }}</p>
    } @else {
      <form class="form" novalidate (submit)="submit($event)">
        @for (field of fields(); track field._uid ?? i; let i = $index) {
          <div class="form-field" [class.wide]="field.type === 'textarea' || field.type === 'checkbox'" [class.invalid]="!!errors()[i]">
            @if (field.type === 'checkbox') {
              <label class="form-check">
                <input
                  #box
                  type="checkbox"
                  [checked]="values()[i] === true"
                  (change)="set(i, box.checked)"
                  [attr.aria-invalid]="!!errors()[i]"
                  [attr.aria-describedby]="errors()[i] ? uid + '-e' + i : null"
                />
                <span>{{ field.label }}@if (field.required) {<span class="req" aria-hidden="true"> *</span>}</span>
              </label>
            } @else {
              <label [attr.for]="uid + '-f' + i">{{ field.label }}@if (field.required) {<span class="req" aria-hidden="true"> *</span>}</label>
              @if (field.type === 'textarea') {
                <textarea
                  #area
                  [id]="uid + '-f' + i"
                  rows="5"
                  [value]="text(i)"
                  (input)="set(i, area.value)"
                  [required]="!!field.required"
                  [attr.aria-invalid]="!!errors()[i]"
                  [attr.aria-describedby]="errors()[i] ? uid + '-e' + i : null"
                ></textarea>
              } @else {
                <input
                  #line
                  [id]="uid + '-f' + i"
                  [type]="field.type ?? 'text'"
                  [value]="text(i)"
                  (input)="set(i, line.value)"
                  [attr.autocomplete]="field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : null"
                  [required]="!!field.required"
                  [attr.aria-invalid]="!!errors()[i]"
                  [attr.aria-describedby]="errors()[i] ? uid + '-e' + i : null"
                />
              }
            }
            @if (errors()[i]) {
              <p [id]="uid + '-e' + i" class="form-error">{{ errors()[i] }}</p>
            }
          </div>
        }

        <!-- Für Menschen unsichtbar; Automaten füllen es aus und verraten sich damit -->
        <div class="form-trap" aria-hidden="true">
          <label [attr.for]="uid + '-w'">Website</label>
          <input #trap [id]="uid + '-w'" type="text" tabindex="-1" autocomplete="off" [value]="website()" (input)="website.set(trap.value)" />
        </div>

        <div class="form-foot wide">
          <button class="btn" type="submit" [disabled]="state() === 'sending'">{{ state() === 'sending' ? 'Wird gesendet …' : data().submitLabel || 'Absenden' }}</button>
          @if (state() === 'failed' && message()) {
            <p class="form-error" role="alert">{{ message() }}</p>
          }
        </div>
      </form>
    }
  `,
})
export class FormularElement implements OnInit {
  readonly data = input.required<FormularElementData>();
  readonly fp = input('');
  readonly elementId = input<number | string>();

  private readonly page = inject(ElysiumPageService);
  protected readonly uid = `elysium-form-${++nextId}`;
  protected readonly fields = computed(() => this.data().fields ?? []);

  protected readonly values = signal<(string | boolean)[]>([]);
  /** Unsichtbares Feld gegen Spam: Menschen lassen es leer */
  protected readonly website = signal('');
  protected readonly errors = signal<Record<number, string>>({});
  protected readonly state = signal<'idle' | 'sending' | 'done' | 'failed'>('idle');
  protected readonly message = signal('');
  private startedAt = Date.now();

  ngOnInit(): void {
    this.values.set(this.fields().map((f) => (f.type === 'checkbox' ? false : '')));
    this.startedAt = Date.now();
  }

  protected set(i: number, value: string | boolean): void {
    this.values.update((values) => {
      const next = [...values];
      next[i] = value;
      return next;
    });
  }

  /** Wert eines Textfelds (Ankreuzfelder haben true/false) */
  protected text(i: number): string {
    const value = this.values()[i];
    return typeof value === 'string' ? value : '';
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.state() === 'sending') return;
    const elementId = this.elementId();
    // Verschachtelt (z. B. in Spalten) hat das Element keine eigene ID – dann kann das CMS die Einsendung nicht zuordnen
    if (elementId === undefined) {
      this.message.set('Dieses Formular kann hier nicht abgeschickt werden – bitte direkt auf der Seite einfügen, nicht in Spalten.');
      this.state.set('failed');
      return;
    }
    this.state.set('sending');
    this.errors.set({});
    this.message.set('');
    const result = await submitForm(this.page.config, elementId, {
      values: this.values(),
      website: this.website(),
      elapsedMs: Date.now() - this.startedAt,
      lang: this.page.data()?.page.lang,
    });
    this.message.set(result.message);
    if (!result.ok) this.errors.set(result.fields);
    this.state.set(result.ok ? 'done' : 'failed');
  }
}
