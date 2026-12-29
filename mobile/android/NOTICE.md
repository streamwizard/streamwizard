# StreamWizard Android app: third-party notices

The app itself is MIT (the repository's root `LICENSE`). These files in the
app come from others and keep their own licences. Libraries the app links
(Gradle and Rust dependencies) are not listed here.

## Geist fonts (SIL Open Font License 1.1)

`app/src/main/res/font/geist.ttf` and `app/src/main/res/font/geist_mono.ttf`:
the variable fonts Geist and Geist Mono 1.200 from
<https://github.com/vercel/geist-font> (release 1.2.0), saved again: only the
date and checksum in the font header differ. The font files carry no copyright
record; the notice below is the one of that release.

```
Copyright (c) 2023 Vercel, in collaboration with basement.studio

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION AND CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

## Lucide icons (ISC)

From <https://lucide.dev>, converted to Android vector drawables, in
`app/src/main/res/drawable/`:

| File | Icon |
|---|---|
| `ic_deck_*.xml` | the icon in the file's name (`ic_deck_map_pin.xml` is map-pin) |
| `ic_minus.xml` | minus |
| `ic_plus.xml` | plus |
| `ic_switcher.xml` | repeat |
| `ic_switcher_city.xml` | building-2 |
| `ic_switcher_degraded.xml` | triangle-alert |
| `ic_switcher_fixed.xml` | map-pin |
| `ic_switcher_hold.xml` | hand |
| `ic_switcher_move.xml` | train-front |
| `ic_switcher_offline.xml` | wifi-off |
| `ic_switcher_own.xml` | sliders-horizontal |
| `ic_switcher_paused.xml` | circle-pause |
| `ic_switcher_remote.xml` | trees |

```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

Some Lucide icons come from the Feather project, here
the `ic_deck_*.xml` of arrow-down, arrow-left, arrow-right, arrow-up, at-sign,
calendar, check, clock, compass, crosshair, dollar-sign, frown, hash,
headphones, info, key, link, lock, meh, minus, monitor, moon, music,
navigation, percent, plus, power, radio, shopping-bag, smartphone, smile,
target, trash-2, tv, x,
`ic_minus.xml` (minus), `ic_plus.xml` (plus), `ic_switcher_degraded.xml`
(triangle-alert) and `ic_switcher_paused.xml` (circle-pause):

```
The MIT License (MIT)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Material icons (Apache License 2.0)

From Google's Material Icons
(<https://github.com/google/material-design-icons>), converted to Android
vector drawables, in `app/src/main/res/drawable/`:

| File | Icon |
|---|---|
| `ic_canvas_crop.xml` | crop |
| `ic_canvas_opacity.xml` | opacity |
| `ic_canvas_rotate.xml` | rotate_right |
| `ic_check.xml` | check |
| `ic_layers.xml` | layers |
| `ic_live_arrow_down.xml` | arrow_downward |
| `ic_live_battery.xml` | battery_std |
| `ic_live_chat.xml` | chat_bubble_outline |
| `ic_live_cloud.xml` | cloud |
| `ic_live_dark.xml` | dark_mode |
| `ic_live_layout.xml` | dashboard |
| `ic_live_mic.xml` | mic |
| `ic_live_mic_off.xml` | mic_off |
| `ic_live_pip.xml` | picture_in_picture_alt |
| `ic_live_privacy.xml` | visibility_off |
| `ic_live_snapshot.xml` | photo_camera |
| `ic_live_starting_soon.xml` | schedule |
| `ic_live_stop.xml` | stop |
| `ic_live_switch_camera.xml` | switch_camera |
| `ic_live_thermostat.xml` | thermostat |
| `ic_live_torch_off.xml` | flashlight_off |
| `ic_live_torch_on.xml` | flashlight_on |
| `ic_live_tune.xml` | tune |
| `ic_live_volume.xml` | volume_up |
| `ic_live_volume_off.xml` | volume_off |
| `ic_smartphone.xml` | smartphone |
| `ic_thermometer.xml` | thermostat |
| `ic_tune.xml` | tune |
| `ic_videocam.xml` | videocam outlined |
| `ic_visibility.xml` | visibility |
| `ic_visibility_off.xml` | visibility_off |
| `ic_wifi.xml` | wifi |

Licensed under the Apache License, Version 2.0. A copy of the licence is at
<https://www.apache.org/licenses/LICENSE-2.0>. Unless required by applicable
law or agreed to in writing, software distributed under the licence is
distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied.

## Twitch glyph (CC0 1.0)

`app/src/main/res/drawable/ic_twitch.xml`: the Twitch icon from Simple Icons
(<https://simpleicons.org>), released under CC0 1.0
(<https://creativecommons.org/publicdomain/zero/1.0/>).

Twitch and the Twitch logo are trademarks of Twitch Interactive, Inc. or its
affiliates. The app uses the glyph only to refer to Twitch; CC0 grants no
trademark rights.
