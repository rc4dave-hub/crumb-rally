import { createFileRoute } from "@tanstack/react-router";
import { handleBeacon } from "@/lib/multiplayer/beacon.server";

const handle = ({ request }: { request: Request }) => handleBeacon(request);

export const Route = createFileRoute("/api/beacon")({
  server: { handlers: { GET: handle, POST: handle } },
});
