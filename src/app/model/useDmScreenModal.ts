import { useSyncExternalStore } from "react";

interface DmScreenModalState {
	isOpen: boolean;
	activeTemplateId: string | null;
}

let state: DmScreenModalState = {
	isOpen: false,
	activeTemplateId: null,
};

const listeners = new Set<() => void>();

function emitChange() {
	listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function getSnapshot(): DmScreenModalState {
	return state;
}

export function setDmScreenOpen(next: boolean | ((prev: boolean) => boolean)) {
	const isOpen = typeof next === "function" ? next(state.isOpen) : next;
	const activeTemplateId = isOpen ? state.activeTemplateId : null;
	if (isOpen === state.isOpen && activeTemplateId === state.activeTemplateId) {
		return;
	}
	state = { isOpen, activeTemplateId };
	emitChange();
}

export function setDmScreenActiveTemplateId(templateId: string | null) {
	if (templateId === state.activeTemplateId) return;
	state = { ...state, activeTemplateId: templateId };
	emitChange();
}

export function useDmScreenModal() {
	const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	return {
		isOpen: snapshot.isOpen,
		activeTemplateId: snapshot.activeTemplateId,
		setOpen: setDmScreenOpen,
		setActiveTemplateId: setDmScreenActiveTemplateId,
	};
}
