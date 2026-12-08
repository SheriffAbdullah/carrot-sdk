# Hardware notes

This page explains behavior of the P1 that can surprise you.

## The printer hides from Bluetooth scans

A Mac can hold a classic Bluetooth connection to the printer. While it does, the printer does not advertise Low Energy, and a scan finds nothing. Closing the connection from software does not work reliably. Forget the printer in the system Bluetooth settings and turn the printer off and on.

Only one device can use the Low Energy link at a time. Close the browser tab or the script that holds it before you start another.

After a stalled job, the printer can also disappear until you turn it off and on.

## An open cover reads as no paper

The P1 has no separate cover switch. With the cover open, the status is `04` (no paper) and the health value `coverOpen` stays false. The SDK error message says so.

## Charging is not reported

With the charger connected and the battery below 100 percent, the status stays `00`. The health reply has no charging field. Use the battery percentage as the only power signal.

## The `tm` value is probably head temperature

The health reply has a `tm` number. It is about 1200 when the printer is cool. It falls during printing and rises again as the head cools. After a 646-row print it read 891, then recovered with a time constant of about 40 seconds. A battery reading would recover much faster. This matches a thermistor, where a lower number means a hotter head. It was not compared with an independent temperature.

## Battery use

One 646-row print (about 80 mm of paper) used 3 percent of the battery. Idle drain was not measured for this release.

## Dark photos print light

The vendor auto-gamma sets brightness from the mean of the whole image. A white background raises the mean, so the subject prints too light. For people on a white background, use `PORTRAIT_PRESET`.

## Print quality limits

The print head is black and white. All grey comes from dithering. Large dark areas can show banding. Density 2 gives the darkest print.
