local jid = require "util.jid";

module:hook("muc-room-created", function(event)
    local room = event.room;
    local name = jid.node(room.jid);
    if not name or not name:match("^[a-f0-9%-]+$") or #name ~= 36 then
        return;
    end
    room.jitsiMetadata = room.jitsiMetadata or {};
    room.jitsiMetadata.asyncTranscription = true;
    room.jitsiMetadata.transcription = { urlParams = { room = name } };
end, -2);
