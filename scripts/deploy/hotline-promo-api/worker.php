<?php
// Promo dialer. Runs as the hotline user under systemd (promo-dialer.service).
// Takes queued calls one at a time, dials through the NewTolet trunk and records the outcome.
declare(strict_types=1);

require __DIR__ . '/lib/db.php';

$cfg = promo_config();
$db = promo_db();

function logline(string $m): void
{
    fwrite(STDOUT, date('Y-m-d H:i:s') . " $m\n");
}

function read_result(string $call_id): ?string
{
    $v = @file_get_contents(promo_result_file($call_id));
    $v = $v === false ? '' : trim($v);
    return in_array($v, ['answered', 'played', 'pressed_1', 'opt_out'], true) ? $v : null;
}

// A call left in "dialing" means the worker died mid-call. Don't redial it automatically.
$db->prepare("UPDATE calls SET status='failed', hangup_cause='worker_restart', updated_at=? WHERE status='dialing'")
    ->execute([time()]);
logline('dialer started');

while (true) {
    $now = time();
    $db->prepare("INSERT INTO meta (key, value) VALUES ('worker_heartbeat', ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value")->execute([(string) $now]);

    $h = (int) date('G', $now);
    if ($h < $cfg['call_window_start_hour'] || $h >= $cfg['call_window_end_hour']) {
        sleep(30);
        continue;
    }

    $st = $db->prepare("SELECT * FROM calls WHERE status='queued' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 1");
    $st->execute([$now]);
    $call = $st->fetch();
    if (!$call) {
        sleep(3);
        continue;
    }
    $id = $call['call_id'];
    $phone = $call['phone'];

    // Re-check here: the number may have opted out or become invalid since it was queued.
    $st = $db->prepare('SELECT 1 FROM dnc WHERE phone = ?');
    $st->execute([$phone]);
    if ($st->fetchColumn() || normalize_phone($phone) !== $phone || !preg_match('/^[a-z0-9_]{1,40}$/', $call['message'])) {
        $db->prepare("UPDATE calls SET status='skipped', hangup_cause='do_not_call', updated_at=? WHERE id=?")
            ->execute([$now, $call['id']]);
        continue;
    }

    $attempt = (int) $call['attempts'] + 1;
    $db->prepare("UPDATE calls SET status='dialing', attempts=?, started_at=?, updated_at=? WHERE id=?")
        ->execute([$attempt, $now, $now, $call['id']]);
    @unlink(promo_result_file($id));

    $vars = implode(',', [
        'origination_caller_id_number=' . $cfg['caller_id_number'],
        'origination_caller_id_name=' . $cfg['caller_id_name'],
        'domain_name=' . $cfg['domain'],
        'domain_uuid=' . $cfg['domain_uuid'],
        'call_direction=outbound',
        'originate_timeout=' . $cfg['originate_timeout'],
        'ignore_early_media=true',
        'hangup_after_bridge=true',
        'promo_call_id=' . $id,
        'promo_message=' . $call['message'],
        'promo_transfer=' . $cfg['transfer_extension'],
    ]);
    logline("call $id -> $phone attempt $attempt");
    try {
        $reply = trim(fs_api("originate {{$vars}}sofia/gateway/{$cfg['gateway']}/$phone &lua(promo_call.lua)", $cfg['originate_timeout'] + 30));
    } catch (Throwable $e) {
        $reply = '-ERR PHONE_SYSTEM_UNREACHABLE';
        logline('error: ' . $e->getMessage());
    }

    if (preg_match('/^\+OK ([0-9a-f-]{36})/', $reply, $m)) {
        $uuid = $m[1];
        $db->prepare('UPDATE calls SET uuid=?, updated_at=? WHERE id=?')->execute([$uuid, time(), $call['id']]);
        $deadline = time() + $cfg['max_call_seconds'];
        $alive = true;
        // A customer who pressed 1 is now talking to the hotline; that call carries on without us.
        while ($alive && read_result($id) !== 'pressed_1' && time() < $deadline) {
            sleep(2);
            try {
                $alive = trim(fs_api("uuid_exists $uuid", 5)) === 'true';
            } catch (Throwable $e) {
                $alive = false;
            }
        }
        $result = read_result($id) ?? 'answered';
        if ($alive && $result !== 'pressed_1') {
            try {
                fs_api("uuid_kill $uuid", 5);
            } catch (Throwable $e) {
            }
        }
        if ($result === 'opt_out') {
            dnc_add($db, $phone, 'pressed_9');
        }
        $end = time();
        $db->prepare("UPDATE calls SET status='answered', result=?, hangup_cause=NULL, ended_at=?, updated_at=? WHERE id=?")
            ->execute([$result, $end, $end, $call['id']]);
        @unlink(promo_result_file($id));
        logline("call $id answered result=$result");
    } else {
        $cause = preg_match('/^-ERR\s+(\S+)/', $reply, $m) ? $m[1] : 'UNKNOWN';
        if ($cause === 'USER_BUSY') {
            $status = 'busy';
        } elseif (in_array($cause, ['NO_ANSWER', 'NO_USER_RESPONSE', 'ORIGINATOR_CANCEL', 'ALLOTTED_TIMEOUT', 'RECOVERY_ON_TIMER_EXPIRE'], true)) {
            $status = 'no_answer';
        } else {
            $status = 'failed';
        }
        $end = time();
        if ($status !== 'failed' && $attempt < $cfg['max_attempts']) {
            $db->prepare("UPDATE calls SET status='queued', hangup_cause=?, next_attempt_at=?, updated_at=? WHERE id=?")
                ->execute([$cause, $end + $cfg['retry_after_seconds'], $end, $call['id']]);
            logline("call $id $status ($cause), retry scheduled");
        } else {
            $db->prepare('UPDATE calls SET status=?, hangup_cause=?, ended_at=?, updated_at=? WHERE id=?')
                ->execute([$status, $cause, $end, $end, $call['id']]);
            logline("call $id $status ($cause), final");
        }
    }

    sleep($cfg['gap_seconds']);
}
