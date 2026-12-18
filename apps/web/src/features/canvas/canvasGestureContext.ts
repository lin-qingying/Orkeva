import { createContext } from 'react';
import type { CanvasGestures } from './canvasGesture';

export const CanvasGestureContext = createContext<CanvasGestures | null>(null);
