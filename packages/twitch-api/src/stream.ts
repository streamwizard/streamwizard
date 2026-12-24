import { TwitchApiBaseClient } from "./base-client";
import { assertIdCount, listIn, repeatedParams } from "./id-list";
import type { Stream, GetStreamsParams, GetStreamsResponse } from "@repo/types/helix";

interface GetStreamKeyResponse {
    data: { stream_key: string }[];
}

export class TwitchStreamsClient extends TwitchApiBaseClient {
    constructor(broadcaster_id: string | null = null) {
        super(broadcaster_id);
    }

    /**
     * Get a single stream for the broadcaster
     * @param options - Options for filtering the stream
     * @returns The stream object or undefined if not live
     */
    async getStream(params: GetStreamsParams = {}): Promise<Stream | undefined> {
        const response = await this.clientApi().get<GetStreamsResponse>(`/streams`, {
            params: {
                user_id: this.broadcaster_id,
                type: params.type || "live",
                first: params.first || 1,
                ...params,
            } as GetStreamsParams,
        });
        return response.data.data[0];
    }

    /**
     * Live state for one channel using the app token. /streams is public data,
     * so this avoids decrypting a broadcaster token on a path that overlay
     * viewers hit — unlike getStream(), which is for authenticated callers.
     * @returns The stream object, or undefined when the channel is offline
     */
    async getStreamWithAppToken(broadcasterId: string): Promise<Stream | undefined> {
        const response = await this.appApi().get<GetStreamsResponse>(`/streams`, {
            params: { user_id: broadcasterId, type: "live", first: 1 },
        });
        return response.data.data[0];
    }

    /**
     * The live streams of up to 100 channels in one call, with the app token.
     * A channel that isn't in the answer is offline, or its stream is one that
     * Twitch keeps out of its lists. Throws when Twitch doesn't answer.
     */
    async getStreamsByIds(broadcasterIds: string[]): Promise<Stream[]> {
        if (broadcasterIds.length === 0) return [];
        assertIdCount("getStreamsByIds", broadcasterIds);
        const response = await this.appApi().get<GetStreamsResponse>(`/streams`, {
            params: { user_id: broadcasterIds, type: "live", first: 100 },
            paramsSerializer: repeatedParams,
        });
        return listIn("getStreamsByIds", response.data);
    }

    /**
     * The broadcaster's primary stream key. A live broadcast credential:
     * callers must gate who gets to see it. Needs the channel:read:stream_key
     * scope on the stored user token.
     */
    async getStreamKey(): Promise<string> {
        const response = await this.clientApi().get<GetStreamKeyResponse>(`/streams/key`, {
            params: { broadcaster_id: this.broadcaster_id },
        });
        const key = response.data.data[0]?.stream_key;
        if (!key) throw new Error("No stream key returned by Twitch API");
        return key;
    }
}
