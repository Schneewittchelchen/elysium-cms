import { NgTemplateOutlet } from '@angular/common';
import { Component, Directive, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { richText, type RichNode } from '../../elysium/core';
import type { ElysiumRichText as ElysiumRichTextDoc } from '../../types/elysium';

/** Gibt der Vorlage unten ihren Typ: `let-nodes` ist eine Liste von Knoten aus `richText()` */
@Directive({ selector: 'ng-template[richNodes]' })
export class RichNodes {
  static ngTemplateContextGuard(_dir: RichNodes, ctx: unknown): ctx is { $implicit: RichNode[] } {
    return true;
  }
}

/**
 * Stellt Richtext aus dem CMS dar. Kein innerHTML – der Kern liefert einen Baum erlaubter Tags, Text bleibt immer
 * Text. Die Vorlage `tree` ruft sich für die Kinder jedes Knotens selbst auf. Ein Tag, das sie nicht kennt (der Kern
 * liefert keines), gibt nur seinen Inhalt aus.
 * field: Feldpfad (z. B. "body") – macht die Texte in der Vorschau des Backends direkt bearbeitbar.
 */
@Component({
  selector: 'elysium-rich-text',
  imports: [NgTemplateOutlet, RouterLink, RichNodes],
  host: { class: 'prose' },
  template: `
    <ng-template richNodes #tree let-nodes>
      @for (node of nodes; track $index) {
        @if (typeof node === 'string') {<ng-container>{{ node }}</ng-container>}
        @else {
          @switch (node.tag) {
            @case ('p') {<p [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></p>}
            @case ('h2') {<h2 [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></h2>}
            @case ('h3') {<h3 [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></h3>}
            @case ('h4') {<h4 [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></h4>}
            @case ('h5') {<h5 [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></h5>}
            @case ('h6') {<h6 [style.text-align]="node.align"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></h6>}
            @case ('ul') {<ul><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></ul>}
            @case ('ol') {<ol><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></ol>}
            @case ('li') {<li><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></li>}
            @case ('blockquote') {<blockquote><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></blockquote>}
            @case ('pre') {<pre><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></pre>}
            @case ('hr') {<hr />}
            @case ('br') {<br />}
            @case ('strong') {<strong><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></strong>}
            @case ('em') {<em><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></em>}
            @case ('u') {<u><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></u>}
            @case ('s') {<s><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></s>}
            @case ('code') {<code><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></code>}
            @case ('span') {<span [attr.data-elysium-field]="node.attrs?.['data-elysium-field']"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></span>}
            @case ('a') {
              @if (node.to) {<a [routerLink]="node.to"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></a>}
              @else {<a [attr.href]="node.attrs?.['href']" [attr.rel]="node.attrs?.['rel']" [attr.target]="node.attrs?.['target']"><ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" /></a>}
            }
            @default {<ng-container *ngTemplateOutlet="tree; context: { $implicit: node.children }" />}
          }
        }
      }
    </ng-template>
    <ng-container *ngTemplateOutlet="tree; context: { $implicit: nodes() }" />
  `,
})
export class ElysiumRichText {
  readonly doc = input<ElysiumRichTextDoc | null | undefined>(null);
  readonly field = input<string>();

  protected readonly nodes = computed(() => richText(this.doc(), this.field()));
}
