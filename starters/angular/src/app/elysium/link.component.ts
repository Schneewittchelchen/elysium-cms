import { LocationStrategy } from '@angular/common';
import { Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { linkTarget } from '../../elysium/core';
import type { ElysiumLink as ElysiumLinkField } from '../../types/elysium';

/**
 * Ein Link-Feld aus dem CMS: Seiten der eigenen Website über den Router, alles andere als geprüfte Adresse.
 * Sitzt direkt auf dem <a> – Klassen und `data-elysium-field` bleiben so am Link:
 *   <a [elysiumLink]="data().link" class="btn">{{ data().buttonLabel }}</a>
 * Ohne Inhalt steht die Bezeichnung des Links selbst darin. Ohne gültiges Ziel bleibt der Link unsichtbar.
 */
@Component({
  selector: 'a[elysiumLink]',
  template: `<ng-content>{{ target()?.label }}</ng-content>`,
  host: {
    '[attr.href]': 'href()',
    '[attr.target]': "target()?.newTab ? '_blank' : null",
    '[attr.rel]': "external() ? 'noopener' : null",
    '[style.display]': "target() ? null : 'none'",
    '(click)': 'navigate($event)',
  },
})
export class ElysiumLink {
  readonly elysiumLink = input<ElysiumLinkField | null>(null);

  private readonly router = inject(Router);
  private readonly location = inject(LocationStrategy);
  protected readonly target = computed(() => linkTarget(this.elysiumLink()));
  protected readonly external = computed(() => {
    const target = this.target();
    return !!target && 'href' in target;
  });
  protected readonly href = computed(() => {
    const target = this.target();
    if (!target) return null;
    return 'to' in target ? this.location.prepareExternalUrl(target.to) : target.href;
  });

  /** Seiten der eigenen Website ohne Neuladen öffnen – wie routerLink; neuer Tab und Klicks mit Taste bleiben beim Browser */
  protected navigate(event: MouseEvent): void {
    const target = this.target();
    if (!target || !('to' in target) || target.newTab) return;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void this.router.navigateByUrl(target.to);
  }
}
