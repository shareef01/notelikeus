# Android runtime session raw captures (qa-p3, emulator-5554)

Host/emulator: `aus_qa_api37` read-only disposable, `-s emulator-5554`; physical phone `520c1f33`
attached to adb but never used. QA stack `notelikeus-p3qa` reset clean before the pass.

## Guest no-upload baseline (before guest note: users=0 notes=0 attachments=0 queue=0; R2 cleared)
After guest note "Guest note one" (label work, checklist items, reminder 5:05 PM) + second note
"Guest photo note" with picture:
```
users=0
notes=0
attachments=0
queue=0
worker PUT /v2/attachments = 0
worker GET /v1/attachments = 0
R2 object blobs = 0
```

## Reminder alarm scheduled (before due time)
```
RTC_WAKEUP #4: Alarm{d71b184 type 0 origWhen 1797782700000 whenElapsed 479998 com.aus.notelikeus}
  tag=*walarm*:com.aus.notelikeus/.data.remote.ReminderReceiver
  type=RTC_WAKEUP origWhen=2026-12-20 17:05:00.000 window=+40s832ms
```
`dumpsys alarm` count for `com.aus.notelikeus/.data.remote.ReminderReceiver` = 1.

## Reminder delivery (~17:05)
```
NotificationRecord(0x053f2530: pkg=com.aus.notelikeus user=UserHandle{0} id=1 tag=guest:1797782452168472 importance=4
  key=0|com.aus.notelikeus|1|guest:1797782452168472|10235:
  Notification(channel=note_reminders shortcut=null contentView=null vibrate=null sound=null defaults=0 flags=AUTO_CANCEL color=0x00000000 vis=PRIVATE))
```
`cmd notification list` contained `0|com.aus.notelikeus|1|guest:1797782452168472|10235`.
Shade screenshot p3-16: "Reminder • now / You have a note reminder"; contentIntent present.
Tapping it opened/kept the guest note editor (`Guest note one`, `Reminder Dec 20, 2026 5:05 PM`).

## Pure committed APK: F12 localized failure on cleartext block
UI: `Couldn't sign in. Check your connection and try again.`
logcat (captured live, buffer later cleared on overlay install):
```
W CloudSyncController: Password sign-in failed (IOException); showing localized message
W CloudSyncController: java.io.IOException: Cleartext HTTP traffic to 10.0.2.2 not permitted
```
(No raw exception text/path/URL is shown in the UI.)

## Emulator death (first boot, pure/overlay 10.0.2.2 attempt)
`/tmp/notelikeus-phase3-qa/logs/emulator.log` tail:
```
ERROR        | bad color buffer handle 256
INFO         | Wait for emulator (pid 649037) 20 seconds to shutdown gracefully before kill; ...
INFO         | Saving snapshot 'default_boot' took 0 ms
```
Host `free -h` around then: available ~0.87 GiB, swap used ~7.5 GiB; qemu RSS ~4.3–4.8 GiB;
`earlyoom` active. `adb` reported `emulator-5554 offline` then the device disappeared.

## Emulator network probes (from emulator shell)
```
nc 10.0.2.2:56326        -> HTTP/1.1 200 OK (GoTrue health)   [with keepalive]
nc 192.168.2.174:56326   -> HTTP/1.1 200 OK                   [LAN IP]
svc wifi disable         -> nc: connect: Network is unreachable (Wi-Fi is the emulator's route)
```
