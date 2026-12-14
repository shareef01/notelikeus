import { create } from 'zustand';
import type { GuestAdoptionOffer } from '@/lib/local/guestAdoptionOffer';

interface GuestAdoptionState {
  /** The open question, for this signed-in account; null when nothing is asked. */
  pending: { userId: string; offer: GuestAdoptionOffer } | null;
  busy: boolean;
  error: string | null;
  ask: (userId: string, offer: GuestAdoptionOffer) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  close: () => void;
}

export const useGuestAdoptionStore = create<GuestAdoptionState>((set) => ({
  pending: null,
  busy: false,
  error: null,
  ask: (userId, offer) => set({ pending: { userId, offer }, busy: false, error: null }),
  setBusy: (busy) => set({ busy }),
  setError: (error) => set({ error }),
  close: () => set({ pending: null, busy: false, error: null }),
}));
