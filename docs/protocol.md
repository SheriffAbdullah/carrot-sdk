# Protocol

This page lists the Bluetooth commands and replies that were observed on a real P1 (firmware V1.9.9). All bytes are hexadecimal.

## Link

The printer uses Bluetooth Low Energy service `FF00`.

| Characteristic | Use |
|---|---|
| `FF02` | Write, with or without response. Send commands here. |
| `FF01` | Notifications. The printer sends replies here. |
| `FF03` | Notifications. The printer sends flow control here. |

`FF03` sends `01 n` to grant n write credits. It sends `02 lo hi` to give the maximum payload. The value `02 c8 00` means 200 bytes.

Send commands in chunks of 20 bytes, about 12 ms apart. With `fastWrite`, send chunks of up to 200 bytes and obey the credits.

## Print job

Send these items in order.

| Step | Bytes |
|---|---|
| Set density | `10 FF 10 00 n` (n is 0, 1, or 2) |
| Enable | `10 FF F1 03` |
| Wake | 12 bytes of `00` |
| Raster | `1D 76 30 00 30 00 rowsLo rowsHi data` |
| Feed | `1B 4A n` |
| Eject | `1D 0C` |
| Stop | `10 FF F1 45` |

The raster data has 48 bytes per row. The leftmost dot is the most significant bit. A set bit prints black.

The job is complete after two `4F 4B` replies. The first answers the density command. The second answers the stop command.

Wait at least 1500 ms between two jobs on one connection. A 500 ms wait made the printer ignore the second job.

## Read commands

| Bytes | Reply |
|---|---|
| `10 FF 20 F0` | Model, for example `P1_JPHL48D`. |
| `10 FF 20 F1` | Firmware version. |
| `10 FF 20 F2` | Serial number. |
| `10 FF 50 F1` | Battery. The second byte is the percentage. |
| `10 FF 40` | Status byte. `00` means ready. |
| `10 FF 70` | `bleName\|mac\|boot\|firmware\|serial\|battery`. |
| `10 FF 11` | Saved density in byte 0. |
| `10 FF 13` | Saved auto power-off, in minutes. |

## Saved settings

| Bytes | Effect | Reply |
|---|---|---|
| `10 FF 10 00 n` | Set density. | `4F 4B` |
| `10 FF 12 hi lo` | Set auto power-off in minutes (16-bit, big endian). 0 means never. | `4F 4B` |

## Status byte

| Value | Meaning | Observed |
|---|---|---|
| `00` | Ready | Yes |
| `04` | No paper, or cover open | Yes |
| `01` | Printing | No |
| `02` | Cover open | Never. This model reports an open cover as `04`. |
| `08` | Low battery | No |
| `10`, `40` | Overheat | No |
| `20` | Charging | Never. This model does not report charging. |

## Asynchronous events

The printer sends these on `FF01` without a request.

| Bytes | Meaning | Observed |
|---|---|---|
| `FF 01` | No paper, or cover opened during a job | Yes |
| `FF 02` | Cover open | No |
| `FF 03`, `FF 13` | Overheat | No |
| `FF 04` | Low battery | No |

## Framed commands

Some commands use a frame.

```
FC FF | length (2 bytes, big endian) | command | payload | XOR
```

The length is the payload size plus the command size, minus 1. The last byte is the XOR of all earlier bytes.

| Command | Reply |
|---|---|
| `40` | JSON with `PRT`, `OPEN`, `PAN`, `VBAT`, `TM`. |
| `02` | Serial number. |
| `03` | Model. |
| `07` | Firmware version. |
| `0E` | Two frames of device information. |

The printer does not answer these commands: speed get and set, heat level, `10 FF B0`, `10 FF 15`, and framed `13`, `23`, `24`, `43`, and `45`.

## Commands that the SDK never sends

These commands can change the identity of the printer or make it unusable. The SDK does not send them.

- Firmware update.
- Factory reset.
- Rename (framed `03`, `04`, and `05`).
