import { Component, computed, forwardRef, input } from '@angular/core';
import type { ColumnsData } from '../../../types/elysium';
import { ElysiumElements } from '../elements.component';

// Verschachtelte Elemente (Feldart „Elemente“) – stellt einfach wieder ElysiumElements dar
@Component({
  selector: 'section[elysium-columns]',
  // forwardRef: ElysiumElements führt diese Komponente selbst in seiner Liste
  imports: [forwardRef(() => ElysiumElements)],
  host: { class: 'container columns' },
  template: `
    <elysium-elements [elements]="left()" nested [prefix]="fp() + 'left.'" />
    <elysium-elements [elements]="right()" nested [prefix]="fp() + 'right.'" />
  `,
})
export class ColumnsElement {
  readonly data = input.required<ColumnsData>();
  readonly fp = input('');

  protected readonly left = computed(() => this.data().left ?? []);
  protected readonly right = computed(() => this.data().right ?? []);
}
