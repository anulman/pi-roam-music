type Target = { person: string; publish(id: string): void; current?: string };

export function offers() {
	const pages = new Map<string, Set<Target>>();
	return {
		connect(chat: string, person: string, publish: (id: string) => void) {
			const target: Target = { person, publish };
			const group = pages.get(chat) ?? new Set<Target>();
			for (const peer of group) {
				peer.current = undefined;
				peer.publish("");
			}
			group.add(target);
			pages.set(chat, group);
			return {
				claim(id: string) {
					if (!group.has(target) || group.size !== 1 || target.current !== id) return false;
					target.current = undefined;
					return true;
				},
				close() {
					if (group.delete(target) && !group.size) pages.delete(chat);
				},
			};
		},
		offer(chat: string, author: string) {
			const id = crypto.randomUUID();
			const group = pages.get(chat);
			const page = group?.size === 1 ? group.values().next().value : undefined;
			if (page?.person === author) {
				page.current = id;
				page.publish(id);
			}
			return id;
		},
	};
}
