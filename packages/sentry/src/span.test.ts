import { describe, expect, it } from "bun:test";
import { cleanSpan, withoutQuery } from "./span";

describe("withoutQuery", () => {
  it("cuts an address off at its query string or fragment", () => {
    expect(withoutQuery("https://api.example.com/clips?after=1")).toBe("https://api.example.com/clips");
    expect(withoutQuery("GET /clips?after=1#top")).toBe("GET /clips");
    expect(withoutQuery("/clips#top")).toBe("/clips");
  });

  it("leaves text that isn't an address alone", () => {
    for (const text of ["Is it live?", "GET /clips", "select id from clips where id = ?", "a/b?c", ""]) {
      expect(withoutQuery(text)).toBe(text);
    }
  });
});

describe("cleanSpan", () => {
  it("drops the query, the body, the ids in the route and the visitor", () => {
    const data: Record<string, string | number> = {
      "http.query": "q",
      "http.fragment": "f",
      "http.client_ip": "ip",
      "http.request.body.data": "b",
      "url.query": "q",
      "url.path.parameter.slug": "s",
      "params.slug": "s",
      "client.port": 1,
      "net.host.ip": "ip",
      "net.sock.peer.addr": "ip",
      "user.ip_address": "ip",
    };
    expect(cleanSpan({ description: "GET /", data }).data).toEqual({});
  });

  it("keeps what a slow request is found by", () => {
    const data = {
      "http.route": "/clips/:id",
      "http.request.method": "GET",
      "http.response.status_code": 200,
      "server.address": "api.example.com",
      "user.id": "00000000-0000-4000-8000-000000000000",
    };
    expect(cleanSpan({ description: "GET /clips/:id", data: { ...data } }).data).toEqual(data);
  });
});
