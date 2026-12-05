import { httpRouter } from "convex/server";
import { googleCallback, googleStart } from "./auth";
import { webhook } from "./telegram";

const http = httpRouter();

http.route({ path: "/telegram", method: "POST", handler: webhook });
http.route({ path: "/auth/google/start", method: "GET", handler: googleStart });
http.route({ path: "/auth/google/callback", method: "GET", handler: googleCallback });

export default http;
