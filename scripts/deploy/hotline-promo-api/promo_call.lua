-- Promo call script. Installed at /usr/share/freeswitch/scripts/promo_call.lua
-- Runs on the customer's leg once they answer (originate ... &lua(promo_call.lua)).
-- Plays promo_<message>.wav, then: 1 = transfer to the hotline menu, 9 = stop calling me.
-- The outcome is written to /home/hotline/promo-api/data/results/<call_id>.txt for the dialer.

local recordings = "/var/lib/freeswitch/recordings/furniture.bditzone.com/"
local results = "/home/hotline/promo-api/data/results/"

local call_id = session:getVariable("promo_call_id") or ""
local message = session:getVariable("promo_message") or "default"
local transfer_to = session:getVariable("promo_transfer") or "7100"
local domain = session:getVariable("domain_name") or "furniture.bditzone.com"

if not message:match("^[a-z0-9_]+$") then message = "default" end
if not transfer_to:match("^%d+$") then transfer_to = "7100" end

local function report(result)
    session:setVariable("promo_result", result)
    if call_id:match("^[0-9a-f]+$") then
        local f = io.open(results .. call_id .. ".txt", "w")
        if f then
            f:write(result)
            f:close()
        end
    end
end

session:answer()
report("answered")
session:sleep(700)

local digit = ""
if session:ready() then
    -- min 1, max 1 digit, 1 try, wait 5s after the message ends, accept only 1 or 9
    digit = session:playAndGetDigits(1, 1, 1, 5000, "", recordings .. "promo_" .. message .. ".wav", "", "^[19]$")
end

if digit == "1" then
    report("pressed_1")
    session:transfer(transfer_to, "XML", domain)
elseif digit == "9" then
    report("opt_out")
    session:hangup()
else
    if session:ready() then report("played") end
    session:hangup()
end
