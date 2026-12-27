import { createContext, useContext } from 'react';

export type FieldControlLabels = { labelledBy?: string; describedBy?: string };

const emptyLabels: FieldControlLabels = {};
export const FieldControlLabelContext = createContext<FieldControlLabels>(emptyLabels);

export function useFieldControlLabels() {
  return useContext(FieldControlLabelContext);
}
