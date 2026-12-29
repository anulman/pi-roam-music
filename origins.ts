const servers: readonly string[] = [];
export const origins = servers.map((value) => {
	const url = new URL(value);
	if (url.protocol !== "https:" || value !== url.origin || !/^[a-z0-9.-]+$/i.test(url.hostname))
		throw Error("Use exact HTTPS music server origins only.");
	return url.origin;
});
