import { useLayoutEffect, useState } from "react";
import { Control } from "./now-playing.tsx";
import styles from "./player.module.css";

function scrollParent(row: HTMLElement) {
	for (let el = row.parentElement; el; el = el.parentElement) {
		if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
	}
	return document.documentElement;
}

function pick(button: HTMLButtonElement, from: number, revision: number, pointer?: number) {
	const row = button.closest<HTMLElement>("[data-queue-row]")!;
	const rows = row.parentElement!.querySelectorAll<HTMLElement>(":scope > [data-queue-row]");
	const pane = scrollParent(row);
	let frame = 0;
	let to = from;
	row.dataset.moving = "";
	function mark(index: number) {
		delete rows[to].dataset.drop;
		to = Math.min(rows.length - 1, Math.max(0, index));
		if (to !== from) rows[to].dataset.drop = to < from ? "before" : "after";
		if (pointer === undefined) rows[to].scrollIntoView({ block: "nearest" });
		return to;
	}
	function point(y: number) {
		cancelAnimationFrame(frame);
		const bounds = pane.getBoundingClientRect();
		const top = Math.max(0, bounds.top);
		const bottom = Math.min(window.innerHeight, bounds.bottom);
		const step = y < top + 32 ? -9 : y > bottom - 32 ? 9 : 0;
		if (step && (step < 0 ? to > 0 : to < rows.length - 1)) {
			const before = pane.scrollTop;
			pane.scrollTop += step;
			if (pane.scrollTop !== before) frame = requestAnimationFrame(() => point(y));
		}
		let index = to;
		while (index > 0 && y < rows[index].getBoundingClientRect().top) index--;
		while (index + 1 < rows.length && y >= rows[index].getBoundingClientRect().bottom) index++;
		if (index !== to) mark(index);
	}
	return {
		revision,
		pointer,
		point,
		mark,
		get to() {
			return to;
		},
		clear() {
			cancelAnimationFrame(frame);
			delete rows[to].dataset.drop;
			delete row.dataset.moving;
		},
	};
}

type Order = {
	title: string;
	index: number;
	count: number;
	revision: number;
	disabled?: boolean;
	move(to: number, keyboard: boolean): void;
};

export function QueueHandle({ title, index, count, revision, disabled, move }: Order) {
	const [drag, setDrag] = useState<ReturnType<typeof pick>>();
	const [position, announce] = useState(0);
	useLayoutEffect(() => {
		if (!drag) return;
		if (disabled || drag.revision !== revision) setDrag(undefined);
		return drag.clear;
	}, [drag, revision, disabled]);
	function drop() {
		setDrag(undefined);
		if (drag && drag.revision === revision && !disabled && drag.to !== index)
			move(drag.to, drag.pointer === undefined);
	}
	if (count < 2) return null;
	return (
		<>
			<Control
				icon="grip"
				aria-disabled={disabled}
				aria-description="Drag or press Space, then use arrow keys, Home or End. Space drops. Escape cancels."
				aria-pressed={!!drag}
				onPointerDown={(e) => {
					if (disabled || !e.isPrimary || e.button !== 0 || drag) return;
					e.currentTarget.setPointerCapture(e.pointerId);
					setDrag(pick(e.currentTarget, index, revision, e.pointerId));
				}}
				onPointerMove={(e) => {
					if (drag?.pointer === e.pointerId) drag.point(e.clientY);
				}}
				onPointerUp={(e) => {
					if (drag?.pointer === e.pointerId) drop();
				}}
				onPointerCancel={() => setDrag(undefined)}
				onLostPointerCapture={(e) => {
					if (drag?.pointer === e.pointerId) setDrag(undefined);
				}}
				onBlur={() => setDrag(undefined)}
				onClick={(e) => {
					if (disabled || e.detail) return;
					if (drag) drop();
					else {
						setDrag(pick(e.currentTarget, index, revision));
						announce(index);
					}
				}}
				onKeyDown={(e) => {
					if (!drag) return;
					const positions: Record<string, number> = {
						ArrowUp: drag.to - 1,
						ArrowDown: drag.to + 1,
						Home: 0,
						End: count - 1,
					};
					if (e.key === "Escape") setDrag(undefined);
					else if (drag.pointer === undefined && Object.hasOwn(positions, e.key))
						announce(drag.mark(positions[e.key]));
					else return;
					e.preventDefault();
					e.stopPropagation();
				}}
			>{`Move ${title}, ${index + 1} of ${count}`}</Control>
			<span className={styles.hidden} aria-live="polite">
				{drag && drag.pointer === undefined && `Position ${position + 1} of ${count}`}
			</span>
		</>
	);
}
