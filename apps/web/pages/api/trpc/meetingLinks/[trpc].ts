import { createNextApiHandler } from "@calcom/trpc/server/createNextApiHandler";
import { meetingLinksRouter } from "@calcom/trpc/server/routers/viewer/meetingLinks";

export default createNextApiHandler(meetingLinksRouter);
