'use client';
import { createContext, useContext } from 'react';
import type { ElysiumPageResponse } from '@/types/elysium';

/**
 * Die gerade gezeigte Seite – für Komponenten tief im Baum, die etwas von der Seite brauchen (z. B. ihre Sprache),
 * ohne dass jede Komponente dazwischen es weiterreichen muss. Gesetzt wird sie dort, wo die Seite geladen wird.
 */
export const ElysiumPageContext = createContext<ElysiumPageResponse | null>(null);

export const useElysiumData = () => useContext(ElysiumPageContext);
