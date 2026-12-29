// Enforce the bound on the stream, including chunked requests without Content-Length.
/** @param {Request} request @param {number} limit */
export async function readSearchJson(request, limit) {
	if (Number(request.headers.get('content-length') || 0) > limit) throw new Error('body-size');
	const reader = request.body?.getReader();
	if (!reader) throw new Error('empty-body');
	const chunks = [];
	let bytes = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > limit) {
				await reader.cancel();
				throw new Error('body-size');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const body = new Uint8Array(bytes);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.length;
	}
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
}
