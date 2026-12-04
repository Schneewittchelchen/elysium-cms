import type { InjectionKey, Ref } from 'vue';
import type { Page } from '../../lib/types';

export type DropZone = 'before' | 'inside' | 'after';
export type TreeAction = 'add-child' | 'add-after' | 'duplicate' | 'template' | 'publish' | 'unpublish' | 'delete' | 'json';

export interface DragState {
  /** Seite, die gerade gezogen wird (erst gesetzt, wenn die Bewegungsschwelle überschritten ist) */
  id: number | null;
  x: number;
  y: number;
  overId: number | null;
  zone: DropZone | null;
  /** Einrückung der Einfügelinie (Tiefe im Baum) */
  depth: number;
}

export interface TreeContext {
  expanded: Set<number>;
  toggle(id: number, open?: boolean): void;
  selectedId: Ref<number | null>;
  flashId: Ref<number | null>;
  drag: DragState;
  startDrag(e: PointerEvent, page: Page): void;
  keyMove(e: KeyboardEvent, page: Page): void;
  isDragged(id: number): boolean;
  /** Ziel eines Klicks auf eine Seite (z. B. /pages/3 oder /visual/3) */
  linkTo(id: number): string;
  action(action: TreeAction, page: Page): void;
}

export const TREE_KEY: InjectionKey<TreeContext> = Symbol('page-tree');

export const ROW_INDENT = 22;
export const indentFor = (depth: number) => 10 + depth * ROW_INDENT;
