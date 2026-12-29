export type Scope = { person: string; session: string; conversation: string; library?: string };
export type Receipt = {
	id: string;
	browser: string;
	library: string;
	session: string;
	conversation: string;
	person: string;
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function libraryId(record: string) {
	const [id, nonce, body] = record.split(".");
	return nonce && body && uuid.test(id) ? id : undefined;
}
export function issue(scope: Scope): Receipt | undefined {
	if (!scope.library || !uuid.test(scope.library) || !scope.person || !scope.session || !scope.conversation) return;
	return {
		person: scope.person,
		session: scope.session,
		conversation: scope.conversation,
		library: scope.library,
		id: crypto.randomUUID(),
		browser: crypto.randomUUID(),
	};
}
export function matches(receipt: Receipt | null, scope: Scope) {
	return (
		!!receipt &&
		uuid.test(receipt.id) &&
		uuid.test(receipt.browser) &&
		uuid.test(receipt.library) &&
		receipt.library === scope.library &&
		receipt.person === scope.person &&
		receipt.session === scope.session &&
		receipt.conversation === scope.conversation
	);
}
