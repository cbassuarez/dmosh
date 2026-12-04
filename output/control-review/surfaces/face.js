/* The review wrapper supplies the native inputs. This face uses SVG geometry
   throughout, including inscription outlines, so a saved face opens offline
   at the same size and with the same lettering in an SVG editor. */
(() => {
  'use strict'

  const effects = {
    bloom: { name: 'P-frame duplication', label: 'Frame repetition', min: 2, max: 5, defaultValue: 4, ticks: [2, 3, 4, 5], format: n => n + '×' },
    shuffle: { name: 'P-frame shuffle', label: 'Shuffle group size', min: 1, max: 8, defaultValue: 3, ticks: [1, 2, 3, 4, 5, 6, 7, 8], format: frames },
    motionExtraction: { name: 'Motion lens', label: 'Frame offset', min: 1, max: 12, defaultValue: 4, ticks: [1, 2, 4, 8, 12], format: frames },
  }
  const layout = {
    width: 264, height: 284, rows: { x: 12, y: 32, width: 240, height: 32 },
    slider: { x: 24, end: 240, y: 185, width: 216 },
    download: { x: 12, y: 232, width: 240, height: 40 },
  }
  const art = new WeakMap()
  const colors = new Map()
  const xlink = 'http://www.w3.org/1999/xlink'
  function frames(n) { return n + (n === 1 ? ' frame' : ' frames') }

  // IBM Plex Sans Medium. Each entry is [advance, editable outline] in
  // the original 1,000-unit em. A visible inscription and its editable
  // text alternative share one labeled group. License lives in the SVG.
  const outlines = {
    " ": [236,""],
    "-": [401,"M339 249H62V360H339Z"],
    "0": [600,"M300 -12Q214 -12 157 31Q101 74 74 154Q48 235 48 349Q48 463 74 544Q101 625 157 668Q214 710 300 710Q387 710 443 668Q499 625 526 544Q552 463 552 349Q552 235 526 154Q499 74 443 31Q387 -12 300 -12ZM300 84Q349 84 377 110Q406 135 419 181Q432 227 432 288V410Q432 471 419 517Q406 563 377 588Q349 614 300 614Q252 614 223 588Q194 563 181 517Q168 471 168 410V288Q168 227 181 181Q194 135 223 110Q252 84 300 84Z"],
    "1": [600,"M561 0H91V94H283V616H275L113 443L44 505L221 698H395V94H561Z"],
    "2": [600,"M541 96V0H67V108L290 307Q343 354 372 398Q400 443 400 490V503Q400 553 370 582Q339 612 287 612Q230 612 199 580Q169 548 156 502L57 540Q72 584 101 623Q130 662 178 686Q226 710 296 710Q367 710 417 683Q467 657 494 611Q520 564 520 504Q520 447 498 402Q476 356 438 316Q400 277 353 237L189 96Z"],
    "3": [600,"M190 411H261Q326 411 357 439Q388 467 388 509V516Q388 564 358 589Q328 615 277 615Q228 615 193 592Q157 570 134 530L58 595Q80 626 109 652Q139 678 181 694Q222 710 280 710Q346 710 397 688Q448 667 478 627Q507 587 507 530Q507 463 468 423Q429 382 373 370V365Q413 358 446 336Q479 315 499 279Q520 243 520 192Q520 131 488 86Q457 40 401 14Q345 -12 271 -12Q206 -12 161 6Q115 24 84 53Q53 81 31 113L114 178Q140 136 175 109Q209 83 270 83Q334 83 368 114Q402 144 402 198V205Q402 259 366 287Q331 315 264 315H190Z"],
    "4": [600,"M466 0H359V136H35V233L318 698H466V225H561V136H466ZM352 595 131 225H359V595Z"],
    "5": [600,"M508 698V600H198L180 353H187Q203 381 221 401Q240 422 267 433Q294 444 333 444Q393 444 441 418Q488 392 516 343Q544 295 544 226Q544 157 515 103Q486 49 430 19Q374 -12 295 -12Q233 -12 189 6Q145 24 115 53Q85 81 64 113L146 178Q172 137 204 110Q236 83 295 83Q359 83 392 118Q426 153 426 214V224Q426 284 392 317Q359 351 297 351Q253 351 225 334Q198 317 179 296L86 309L112 698Z"],
    "6": [600,"M302 -12Q226 -12 171 21Q115 54 86 115Q56 176 56 260Q56 336 79 403Q101 470 138 526Q175 582 219 626Q262 670 306 698H456Q377 641 320 588Q263 534 227 475Q190 416 173 341L180 339Q195 367 216 390Q237 413 268 427Q299 441 342 441Q401 441 447 415Q494 388 520 340Q547 291 547 225Q547 156 517 102Q486 48 431 18Q377 -12 302 -12ZM302 80Q342 80 371 95Q399 110 415 139Q431 168 431 209V222Q431 263 415 292Q399 321 371 336Q342 351 302 351Q261 351 233 336Q204 321 188 292Q173 263 173 222V209Q173 168 188 139Q204 110 233 95Q261 80 302 80Z"],
    "7": [600,"M290 0H171L424 605H160V476H63V698H536V600Z"],
    "8": [600,"M300 -12Q220 -12 164 14Q108 41 79 87Q50 133 50 190Q50 260 89 302Q127 345 190 362V370Q136 389 104 430Q71 471 71 531Q71 611 131 661Q191 710 300 710Q409 710 469 661Q529 611 529 531Q529 471 496 430Q464 389 410 370V362Q473 345 511 302Q550 260 550 190Q550 133 521 87Q492 41 437 14Q381 -12 300 -12ZM300 79Q363 79 397 108Q432 137 432 189V209Q432 260 397 290Q363 319 300 319Q237 319 203 290Q168 260 168 209V189Q168 137 203 108Q237 79 300 79ZM300 406Q357 406 388 432Q419 458 419 505V520Q419 567 388 593Q357 619 300 619Q243 619 212 593Q181 567 181 520V505Q181 458 212 432Q243 406 300 406Z"],
    "9": [600,"M544 438Q544 362 521 295Q499 228 462 172Q425 116 381 72Q338 28 294 0H144Q223 58 280 111Q337 164 373 223Q410 282 427 357L420 359Q406 332 384 309Q363 285 333 271Q302 257 258 257Q199 257 153 284Q106 310 80 359Q53 407 53 473Q53 543 83 597Q114 650 169 680Q224 710 298 710Q375 710 430 677Q485 644 514 583Q544 522 544 438ZM298 347Q339 347 367 362Q396 377 412 406Q427 435 427 476V489Q427 530 412 559Q396 588 367 603Q339 618 298 618Q258 618 229 603Q201 588 185 559Q169 530 169 489V476Q169 435 185 406Q201 377 229 362Q258 347 298 347Z"],
    "D": [682,"M86 0V698H333Q422 698 489 659Q555 621 591 543Q628 466 628 349Q628 232 591 155Q555 77 489 39Q422 0 333 0ZM199 100H333Q385 100 424 122Q464 144 485 187Q507 230 507 293V405Q507 468 485 511Q464 554 424 576Q385 598 333 598H199Z"],
    "E": [593,"M533 0H86V698H533V598H199V403H502V303H199V100H533Z"],
    "F": [570,"M199 0H86V698H522V598H199V403H486V303H199Z"],
    "M": [815,"M86 0V698H219L334 480L407 343H410L483 480L598 698H729V0H621V419V532H617L561 422L407 142L255 421L198 535H194V419V0Z"],
    "P": [627,"M199 0H86V698H386Q450 698 495 672Q541 646 565 599Q589 552 589 488Q589 425 565 378Q541 331 495 305Q450 278 386 278H199ZM199 599V377H379Q407 377 428 387Q448 397 459 417Q470 436 470 464V512Q470 541 459 560Q448 579 428 589Q407 599 379 599Z"],
    "S": [599,"M295 -12Q208 -12 146 20Q84 53 40 106L119 179Q155 134 199 111Q244 88 301 88Q368 88 402 118Q436 149 436 199Q436 226 426 246Q416 266 392 279Q368 292 328 300L266 311Q198 324 153 349Q107 374 84 415Q61 455 61 510Q61 572 91 617Q121 662 176 686Q232 710 306 710Q385 710 443 682Q501 655 541 603L462 533Q435 568 396 589Q357 610 299 610Q239 610 206 586Q174 562 174 516Q174 487 186 468Q198 449 222 437Q247 425 284 418L346 405Q416 392 461 366Q506 340 527 300Q549 261 549 205Q549 140 519 91Q489 43 432 15Q375 -12 295 -12Z"],
    "a": [549,"M520 0H459Q429 0 407 14Q386 27 375 52Q364 77 364 111V120L395 87H360Q345 39 305 13Q265 -12 208 -12Q128 -12 84 30Q40 72 40 143Q40 195 65 229Q91 264 140 282Q189 299 262 299H356V343Q356 390 330 417Q304 443 249 443Q204 443 174 423Q145 402 125 372L60 431Q86 475 133 503Q181 532 256 532Q356 532 411 484Q465 437 465 350V89H520ZM356 229H264Q207 229 179 211Q151 193 151 159V141Q151 107 175 89Q199 71 239 71Q273 71 299 81Q325 91 340 110Q356 129 356 154Z"],
    "c": [509,"M279 -12Q166 -12 104 62Q42 135 42 260Q42 385 104 458Q166 532 279 532Q357 532 407 497Q457 462 479 404L389 362Q378 398 350 420Q322 441 279 441Q219 441 188 404Q157 366 157 306V214Q157 154 188 116Q219 78 279 78Q326 78 355 102Q384 125 401 164L483 120Q458 56 406 22Q354 -12 279 -12Z"],
    "d": [592,"M405 0V86H400Q382 40 344 14Q306 -12 254 -12Q189 -12 142 20Q96 53 71 114Q47 175 47 260Q47 346 71 406Q96 467 142 499Q189 532 254 532Q306 532 345 506Q384 481 400 434H405V740H514V0ZM287 80Q320 80 347 92Q373 103 389 123Q405 144 405 174V350Q405 377 389 397Q373 417 347 428Q320 439 287 439Q231 439 196 402Q162 365 162 305V215Q162 155 196 118Q231 80 287 80Z"],
    "e": [555,"M283 -12Q209 -12 155 22Q101 55 72 116Q42 177 42 260Q42 343 71 403Q100 464 153 498Q206 532 280 532Q357 532 408 497Q460 463 486 404Q512 345 512 273V232H156V215Q156 155 191 116Q227 78 293 78Q341 78 374 99Q407 120 429 156L494 93Q464 46 410 17Q355 -12 283 -12ZM282 447Q244 447 216 430Q187 412 172 382Q156 351 156 311V304H398V314Q398 354 384 384Q370 414 344 430Q318 447 282 447Z"],
    "f": [340,"M105 0V431H26V520H105V606Q105 669 139 704Q172 740 237 740H323V651H214V520H323V431H214V0Z"],
    "g": [538,"M535 -49Q535 -103 508 -139Q480 -176 422 -194Q364 -212 270 -212Q186 -212 134 -197Q81 -182 58 -154Q34 -126 34 -87Q34 -44 58 -20Q81 5 123 13V24Q94 33 79 54Q64 75 64 104Q64 144 91 166Q119 187 157 196V200Q110 222 86 262Q61 302 61 354Q61 407 86 447Q110 487 157 510Q203 532 268 532Q295 532 319 528Q342 524 363 516V530Q363 565 380 584Q397 603 431 603H510V516H405V495Q440 471 459 435Q477 399 477 354Q477 302 453 262Q428 222 382 200Q335 178 269 178Q250 178 233 180Q215 182 201 186Q182 179 167 166Q152 154 152 134Q152 113 171 104Q189 95 224 95H352Q448 95 491 57Q535 19 535 -49ZM433 -61Q433 -33 411 -18Q390 -2 337 -2H161Q143 -12 134 -28Q126 -43 126 -62Q126 -93 151 -113Q176 -133 237 -133H305Q369 -133 401 -115Q433 -97 433 -61ZM269 256Q317 256 343 278Q370 300 370 344V365Q370 409 343 431Q317 453 269 453Q221 453 195 431Q168 409 168 365V344Q168 300 195 278Q221 256 269 256Z"],
    "h": [580,"M78 0V740H187V434H192Q209 476 244 504Q278 532 338 532Q418 532 463 479Q507 426 507 330V0H398V317Q398 378 374 409Q351 439 300 439Q271 439 246 430Q220 420 203 400Q187 380 187 350V0Z"],
    "i": [265,"M133 613Q99 613 84 629Q68 645 68 670V687Q68 712 84 728Q99 744 133 744Q167 744 182 728Q197 712 197 687V670Q197 645 182 629Q167 613 133 613ZM78 0V520H187V0Z"],
    "l": [285,"M259 0H190Q134 0 106 29Q78 59 78 109V740H187V89H259Z"],
    "m": [882,"M187 0H78V520H187V434H192Q208 475 240 503Q273 532 332 532Q384 532 425 506Q466 481 485 426H488Q502 469 542 501Q582 532 646 532Q724 532 766 479Q809 426 809 330V0H700V317Q700 378 677 409Q654 439 605 439Q578 439 553 430Q528 420 513 400Q498 380 498 350V0H389V317Q389 378 366 409Q343 439 295 439Q268 439 243 430Q218 420 203 400Q187 380 187 350Z"],
    "n": [580,"M187 0H78V520H187V434H192Q209 476 244 504Q278 532 338 532Q418 532 463 479Q507 426 507 330V0H398V317Q398 378 374 409Q351 439 300 439Q271 439 246 430Q220 420 203 400Q187 380 187 350Z"],
    "o": [562,"M281 -12Q208 -12 155 22Q101 55 72 116Q42 177 42 260Q42 343 72 404Q101 465 155 498Q208 532 281 532Q353 532 407 498Q460 465 490 404Q519 343 519 260Q519 177 490 116Q460 55 407 22Q353 -12 281 -12ZM281 79Q337 79 371 113Q404 148 404 216V304Q404 372 371 407Q337 441 281 441Q226 441 192 407Q157 372 157 304V216Q157 148 192 113Q226 79 281 79Z"],
    "p": [592,"M78 -200V520H187V434H192Q208 481 247 506Q286 532 338 532Q404 532 450 499Q496 467 521 406Q545 346 545 260Q545 175 521 114Q496 53 450 20Q404 -12 338 -12Q286 -12 248 14Q210 40 192 86H187V-200ZM305 80Q362 80 396 118Q430 155 430 215V305Q430 365 396 402Q362 439 305 439Q272 439 245 428Q219 417 203 397Q187 377 187 350V174Q187 144 203 123Q219 103 245 92Q272 80 305 80Z"],
    "r": [383,"M187 0H78V520H187V417H192Q200 443 218 467Q235 490 264 505Q293 520 335 520H364V415H321Q278 415 248 405Q218 395 203 377Q187 359 187 332Z"],
    "s": [494,"M243 -12Q170 -12 120 14Q69 40 32 86L102 150Q131 116 166 96Q202 76 249 76Q297 76 320 94Q344 113 344 146Q344 171 327 188Q311 205 270 211L222 217Q170 225 131 243Q92 261 72 292Q51 324 51 372Q51 448 105 490Q158 532 244 532Q291 532 326 522Q361 512 388 494Q415 475 438 449L371 385Q351 409 319 426Q286 444 244 444Q200 444 178 426Q156 409 156 379Q156 349 175 334Q195 319 236 312L284 306Q370 293 409 256Q449 218 449 155Q449 105 423 67Q398 30 352 9Q306 -12 243 -12Z"],
    "t": [365,"M317 0H222Q166 0 136 30Q107 61 107 114V431H26V520H70Q97 520 108 532Q118 544 118 571V662H216V520H325V431H216V89H317Z"],
    "u": [580,"M393 0V86H388Q374 47 341 18Q307 -12 242 -12Q163 -12 118 41Q73 93 73 189V520H182V203Q182 143 206 112Q231 80 281 80Q310 80 335 90Q361 100 377 120Q393 140 393 170V520H502V0Z"],
    "w": [799,"M168 0 26 520H132L185 302L232 104H235L289 302L352 520H450L514 302L569 104H572L618 302L672 520H773L633 0H510L441 237L400 385H397L357 237L288 0Z"],
    "x": [530,"M20 0 203 263 25 520H151L268 339H271L390 520H507L329 264L510 0H384L264 189H261L136 0Z"],
    "z": [487,"M451 0H36V88L315 431H45V520H444V436L161 89H451Z"],
    "×": [600,"M450 84 300 239 150 84 86 147 237 302 86 458 150 521 300 366 450 521 514 458 363 302 514 147Z"],
    "…": [843,"M144 -12Q107 -12 89 8Q72 27 72 56V72Q72 102 89 120Q107 139 144 139Q182 139 199 120Q217 102 217 72V56Q217 27 199 8Q182 -12 144 -12ZM421 -12Q384 -12 366 8Q349 27 349 56V72Q349 102 366 120Q384 139 421 139Q459 139 476 120Q494 102 494 72V56Q494 27 476 8Q459 -12 421 -12ZM699 -12Q662 -12 644 8Q626 27 626 56V72Q626 102 644 120Q662 139 699 139Q737 139 754 120Q772 102 772 72V56Q772 27 754 8Q737 -12 699 -12Z"]
  }
  const fontLicense = "Copyright \u00a9 2017 IBM Corp. with Reserved Font Name \"Plex\"\n\nThis Font Software is licensed under the SIL Open Font License, Version 1.1.\nThis license is copied below, and is also available with a FAQ at:\nhttps://openfontlicense.org\n\n\n-----------------------------------------------------------\nSIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n-----------------------------------------------------------\n\nPREAMBLE\nThe goals of the Open Font License (OFL) are to stimulate worldwide\ndevelopment of collaborative font projects, to support the font creation\nefforts of academic and linguistic communities, and to provide a free and\nopen framework in which fonts may be shared and improved in partnership\nwith others.\n\nThe OFL allows the licensed fonts to be used, studied, modified and\nredistributed freely as long as they are not sold by themselves. The\nfonts, including any derivative works, can be bundled, embedded, \nredistributed and/or sold with any software provided that any reserved\nnames are not used by derivative works. The fonts and derivatives,\nhowever, cannot be released under any other type of license. The\nrequirement for fonts to remain under this license does not apply\nto any document created using the fonts or their derivatives.\n\nDEFINITIONS\n\"Font Software\" refers to the set of files released by the Copyright\nHolder(s) under this license and clearly marked as such. This may\ninclude source files, build scripts and documentation.\n\n\"Reserved Font Name\" refers to any names specified as such after the\ncopyright statement(s).\n\n\"Original Version\" refers to the collection of Font Software components as\ndistributed by the Copyright Holder(s).\n\n\"Modified Version\" refers to any derivative made by adding to, deleting,\nor substituting -- in part or in whole -- any of the components of the\nOriginal Version, by changing formats or by porting the Font Software to a\nnew environment.\n\n\"Author\" refers to any designer, engineer, programmer, technical\nwriter or other person who contributed to the Font Software.\n\nPERMISSION & CONDITIONS\nPermission is hereby granted, free of charge, to any person obtaining\na copy of the Font Software, to use, study, copy, merge, embed, modify,\nredistribute, and sell modified and unmodified copies of the Font\nSoftware, subject to the following conditions:\n\n1) Neither the Font Software nor any of its individual components,\nin Original or Modified Versions, may be sold by itself.\n\n2) Original or Modified Versions of the Font Software may be bundled,\nredistributed and/or sold with any software, provided that each copy\ncontains the above copyright notice and this license. These can be\nincluded either as stand-alone text files, human-readable headers or\nin the appropriate machine-readable metadata fields within text or\nbinary files as long as those fields can be easily viewed by the user.\n\n3) No Modified Version of the Font Software may use the Reserved Font\nName(s) unless explicit written permission is granted by the corresponding\nCopyright Holder. This restriction only applies to the primary font name as\npresented to the users.\n\n4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font\nSoftware shall not be used to promote, endorse or advertise any\nModified Version, except to acknowledge the contribution(s) of the\nCopyright Holder(s) and the Author(s) or with their explicit written\npermission.\n\n5) The Font Software, modified or unmodified, in part or in whole,\nmust be distributed entirely under this license, and must not be\ndistributed under any other license. The requirement for fonts to\nremain under this license does not apply to any document created\nusing the Font Software.\n\nTERMINATION\nThis license becomes null and void if any of the above conditions are\nnot met.\n\nDISCLAIMER\nTHE FONT SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND,\nEXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF\nMERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT\nOF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE\nCOPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,\nINCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL\nDAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING\nFROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM\nOTHER DEALINGS IN THE FONT SOFTWARE.\n"

  function glyphId(char) { return 'face-type-' + char.codePointAt(0).toString(16) }
  function inscription(value, x, baseline, size, anchor = 'start') {
    const chars = [...String(value)]
    let advance = 0
    const contour = chars.map(char => {
      const cursor = advance
      advance += outlines[char][0]
      return char === ' ' ? '' : '<use xlink:href="#' + glyphId(char) + '" x="' + cursor + '"/>'
    }).join('')
    const shift = anchor === 'end' ? advance : anchor === 'middle' ? advance / 2 : 0
    const scale = size / 1000
    return '<g aria-label="' + value + '"><g data-part="lettering" transform="translate(' + (x - shift * scale) + ' ' + baseline + ') scale(' + scale + ' ' + -scale + ')">' + contour + '</g>' +
      '<text display="none" x="' + x + '" y="' + baseline + '" font-family="IBM Plex Sans, sans-serif" font-weight="500" font-size="' + size + '" text-anchor="' + anchor + '">' + value + '</text></g>'
  }

  function ramp(id, stops, x2 = '20%', y2 = '100%') {
    return '<linearGradient id="' + id + '" x1="0%" y1="0%" x2="' + x2 + '" y2="' + y2 + '">' +
      stops.map(([offset, color]) => '<stop offset="' + offset + '" stop-color="' + color + '"/>').join('') + '</linearGradient>'
  }

  function effectRow(id, index) {
    const name = effects[id].name
    const y = layout.rows.y + layout.rows.height * index
    return '<g id="part-item-' + id + '" data-part="item" data-effect="' + id + '" transform="translate(12 ' + y + ')">' +
      '<rect data-well="" x=".5" y=".5" width="239" height="31" fill="url(#item-well)" stroke="#9c9d9b"/>' +
      '<path data-lip="" d="M1 31.5h238.5V1" fill="none" stroke="#fff"/>' +
      '<g data-part="item-face"><rect data-surface="" x="1" y="1" width="238" height="28.75" fill="url(#item-top)"/>' +
      '<rect data-depth-shade="" x="1" y="1" width="238" height="28.75" fill="#343736"/>' +
      '<path data-rim="" d="M1.5 29V1.5h237" fill="none" stroke="#fff" stroke-width=".8"/>' +
      '<path data-edge="" d="M238.5 2v27.5H1.5" fill="none" stroke="#838581" stroke-width=".65"/>' +
      '<g transform="translate(12 12.5)">' +
      '<path d="M0 7h7v-7" fill="none" stroke="#fff" stroke-width="1.5"/>' +
      '<rect width="7" height="7" fill="#56595a"/><rect x=".75" y=".75" width="5.5" height="5.5" fill="url(#lamp-off)"/>' +
      '<g data-lamp=""><rect x=".25" y=".25" width="6.5" height="6.5" fill="url(#lamp-on)" opacity=".12" filter="url(#small-spill)"/>' +
      '<rect width="7" height="7" fill="url(#lamp-on)"/>' +
      '<path d="M1 5.6V1h4.6" fill="none" stroke="#fff" stroke-opacity=".29" stroke-width=".65"/>' +
      '<path d="M2 1.4h2.3" stroke="#fff" stroke-opacity=".46" stroke-width=".6"/></g></g>' +
      '<g data-label="">' + inscription(name, 31, 20.75, 14) + '</g></g></g>'
  }

  function createFace(host) {
    const typeDefs = Object.entries(outlines).filter(([, glyph]) => glyph[1]).map(([char, glyph]) =>
      '<path id="' + glyphId(char) + '" d="' + glyph[1] + '"/>').join('')
    host.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="' + xlink + '" width="264" height="284" viewBox="0 0 264 284" aria-hidden="true" focusable="false" style="display:block;width:100%;height:auto">' +
      '<title>Effect control surface</title><metadata>' + fontLicense + '</metadata><defs>' + typeDefs +
      ramp('stock', [[0, '#f6f6f5'], ['100%', '#f2f2f1']], '95%', '100%') +
      ramp('item-top', [[0, '#f6f6f5'], ['100%', '#efefed']]) +
      ramp('item-well', [[0, '#929491'], ['20%', '#ccceca'], ['100%', '#d4d5d1']], '0%', '100%') +
      ramp('lamp-off', [[0, '#6f7171'], ['35%', '#8c8e8f'], ['100%', '#7c7d7e']]) +
      ramp('lamp-on', [[0, '#fff'], ['30%', '#fff'], ['64%', '#fff'], ['100%', '#fff']], '37%', '100%') +
      ramp('key-ink', [[0, '#fff'], ['40%', '#fff'], ['100%', '#fff']]) +
      ramp('slot', [[0, '#444546'], ['55%', '#656667'], ['100%', '#8b8b8b']], '0%', '100%') +
      ramp('thumb-top', [[0, '#f4f4f2'], ['30%', '#e5e6e4'], ['58%', '#d7d8d6'], ['100%', '#b9bab8']], '12%', '100%') +
      ramp('key-top', [[0, '#f7f5ef'], ['26%', '#f0eee8'], ['100%', '#dedcd6']], '8%', '100%') +
      ramp('key-well', [[0, '#747570'], ['14%', '#a2a39f'], ['100%', '#a3a39d']], '0%', '100%') +
      '<filter id="small-spill" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="1"/></filter>' +
      '<path id="face-download" d="M6.5 1v8.4m-3-3.05 3 3.05 3-3.05M1 10.3v2h11v-2"/>' +
      '<path id="face-export" d="M5 8.65 11.5 2.1m-4.1 0h4.1v4.1M1 9.7v2.6h11V9.7"/>' +
      '</defs>' +
      '<g id="chassis" data-part="chassis"><rect width="264" height="284" fill="url(#stock)"/>' +
      '<path d="M.5 283V.5H263" fill="none" stroke="#fff"/><path d="M263.5 0v283.5H0" fill="none" stroke="#c6c7c7"/></g>' +
      '<g fill="#303131">' + inscription('Effect', 18, 22, 13) + '</g>' +
      Object.keys(effects).map(effectRow).join('') +
      '<path d="M13 143.5h238" stroke="#d2d2d1"/><path d="M13 144.5h238" stroke="#fff" stroke-opacity=".67"/>' +
      '<g id="part-parameter" fill="#343536"></g><g id="part-readout" fill="#505151"></g>' +
      '<g id="part-slider" data-part="slider"><path d="M16 187.5h232" stroke="#fff" stroke-opacity=".87"/>' +
      '<rect x="16" y="183.5" width="232" height="3" fill="url(#slot)"/>' +
      '<path d="M16 184h232" stroke="#333435" stroke-opacity=".50" stroke-width=".65"/>' +
      '<g id="part-scale"></g><g id="part-thumb" data-part="thumb">' +
      '<path d="M-7 6.5H8.5V-4" fill="none" stroke="#494b4a" stroke-opacity=".30"/>' +
      '<rect x="-7.5" y="-5.5" width="15" height="11" fill="url(#thumb-top)" stroke="#6d706e"/>' +
      '<path d="M-6.75 4V-4.75h13.5" fill="none" stroke="#fff" stroke-opacity=".93" stroke-width=".7"/>' +
      '<rect x="-1.35" y="-4.3" width="2.7" height="8.6" fill="#5a5c5a"/><rect x="-.8" y="-3.7" width="1.6" height="7.4" fill="url(#key-ink)"/>' +
      '</g></g>' +
      '<g id="part-download" data-part="download"><rect x="12.5" y="232.5" width="239" height="39" fill="url(#key-well)" stroke="#93948f"/>' +
      '<path d="M12 272.5h240" stroke="#fff" stroke-opacity=".9"/>' +
      '<path id="part-key-shadow" d="M13.5 271h237V234" fill="none" stroke="#565851" stroke-width="1.25"/>' +
      '<g id="part-key" data-part="key"><rect x="13.5" y="233.5" width="237" height="36" fill="url(#key-top)" stroke="#a6a6a0"/>' +
      '<rect data-depth-shade="" x="14" y="234" width="236" height="35" fill="#44453e"/>' +
      '<path data-rim="" d="M14.5 268v-34h235" fill="none" stroke="#fff" stroke-width="1"/>' +
      '<path data-edge="" d="M250 234.5v35H14.5" fill="none" stroke="#908f89" stroke-width="1"/>' +
      '<g data-action-mark="" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
      '<use transform="translate(0 .55)" stroke="#fff" stroke-width="2.1" opacity=".8"/>' +
      '<use data-glyph="" stroke="url(#key-ink)" stroke-width="1.75"/></g>' +
      '<g data-label="" fill="#292b29"></g></g></g></svg>'
    const svg = host.firstElementChild
    const get = id => svg.querySelector('#' + id)
    const state = { svg, get, parts: bindParts(svg), effect: null, value: null, accent: null, tracks: {}, frame: 0 }
    art.set(host, state)
    return state
  }

  function tint(svg, color) {
    if (!colors.has(color)) {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.fillStyle = '#ff5135'
      if (color) ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      colors.set(color, Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3))
    }
    const rgb = colors.get(color)
    const mix = (neutral, fraction) => '#' + rgb.map(v =>
      Math.round(v * (1 - fraction) + neutral * fraction).toString(16).padStart(2, '0')).join('')
    const stops = (id, paints) => svg.querySelectorAll('#' + id + ' stop').forEach((stop, i) => {
      stop.setAttribute('stop-color', paints[i])
    })
    stops('lamp-on', [mix(255, .47), mix(255, .14), mix(80, .04), mix(30, .46)])
    // A light key needs darker pigment as a yellow or green session hue
    // approaches its surface luminance. Preserve hue while lowering value.
    let pigment = rgb.slice()
    const luminance = c => c.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
    while (luminance(pigment) > .173) pigment = pigment.map(v => v * .95)
    const ink = strength => '#' + pigment.map(v => Math.round(v * strength).toString(16).padStart(2, '0')).join('')
    stops('key-ink', [ink(1), ink(.96), ink(.78)])
  }

  function sliderX(config, value) { return 24 + 216 * (value - config.min) / (config.max - config.min) }

  function makeScale(config, effect) {
    let drawing = ''
    for (let n = config.min; n <= config.max; n++) {
      const labelled = config.ticks.includes(n)
      // Center the one-pixel stroke on the pixel grid at actual size.
      const x = Math.round(sliderX(config, n)) + .5
      drawing += '<path d="M' + x + ' 195v' + (labelled ? '4' : '2') + '" stroke="' + (labelled ? '#878888' : '#b1b1b0') + '"/>'
      if (labelled) drawing += inscription(effect === 'bloom' ? n + '×' : n, sliderX(config, n), 213, 11, 'middle')
    }
    return '<g fill="#585959">' + drawing + '</g>'
  }

  function bindParts(svg) {
    const find = selector => svg.querySelector(selector)
    const key = find('#part-key')
    const rows = Object.fromEntries(Object.keys(effects).map(id => {
      const well = find('#part-item-' + id)
      const at = selector => well.querySelector(selector)
      return [id, { well, cap: at('[data-part="item-face"]'), recess: at('[data-well]'), shade: at('[data-depth-shade]'),
        rim: at('[data-rim]'), edge: at('[data-edge]'), lamp: at('[data-lamp]'), label: at('[data-label]') }]
    }))
    return { key, keyRim: key.querySelector('[data-rim]'), keyEdge: key.querySelector('[data-edge]'),
      keyShade: key.querySelector('[data-depth-shade]'), keyShadow: find('#part-key-shadow'),
      slider: find('#part-slider'), thumb: find('#part-thumb'), rows }
  }

  const keyDepth = { flush: 0, proud: -1, down: 1.5 }
  const desktopAction = { idle: 'Export…', exporting: 'Exporting…', exported: 'Exported' }
  const rounded = n => +n.toFixed(4)
  function setOpacity(node, value) { node.setAttribute('opacity', String(rounded(value))) }

  function setAction(svg, platform, exportState) {
    if (svg.dataset.platform === platform && svg.dataset.exportState === exportState) return
    const label = platform === 'desktop' ? desktopAction[exportState] : 'Download'
    const symbol = platform === 'desktop' ? 'export' : 'download'
    const textWidth = [...label].reduce((sum, char) => sum + outlines[char][0], 0) * 14 / 1000
    const x = (layout.width - 22 - textWidth) / 2
    const mark = svg.querySelector('#part-key [data-action-mark]')
    mark.setAttribute('transform', 'translate(' + rounded(x) + ' 245.2)')
    for (const use of mark.querySelectorAll('use')) use.setAttributeNS(xlink, 'xlink:href', '#face-' + symbol)
    mark.querySelector('[data-glyph]').dataset.glyph = symbol
    svg.querySelector('#part-key [data-label]').innerHTML = inscription(label, x + 22, 256.35, 14)
    svg.dataset.platform = platform
    svg.dataset.exportState = exportState
  }

  function setIntent(parts, state) {
    parts.key.dataset.phase = state.phase
    parts.key.dataset.pressed = String(state.phase === 'down')
    parts.slider.dataset.dragging = String(state.dragging)
    for (const [id, row] of Object.entries(parts.rows)) {
      const selected = id === state.effect
      row.well.dataset.selected = String(selected)
      row.well.dataset.armed = String(id === state.armed)
      setOpacity(row.lamp, selected ? 1 : 0)
      row.label.setAttribute('fill', selected ? '#171818' : '#393b39')
    }
  }

  function targets(state) {
    const config = effects[state.effect]
    const thumb = sliderX(config, state.value)
    const pose = { key: keyDepth[state.phase], thumb }
    for (const id of Object.keys(effects)) pose[id] = id === state.armed ? 1.9 : id === state.effect ? 1.5 : 0
    return pose
  }

  function drawPose(parts, state, pose) {
    // Reveal the fixed well behind a rigid moving cap. The rim and contact
    // shadow use the same elevation, independently of pointer state.
    const height = pose.key
    parts.key.setAttribute('transform', 'translate(0 ' + rounded(height) + ')')
    const compressed = (height + 1) / 2.5
    setOpacity(parts.keyShadow, .68 - .44 * compressed)
    setOpacity(parts.keyRim, .96 - .52 * compressed)
    setOpacity(parts.keyEdge, .70 - .46 * compressed)
    setOpacity(parts.keyShade, .055 * compressed)
    parts.thumb.setAttribute('transform', 'translate(' + rounded(pose.thumb) + ' 185)')
    for (const [id, row] of Object.entries(parts.rows)) {
      const depth = pose[id]
      const inset = depth / 1.9
      const hover = state.hover === id ? .03 : 0
      row.cap.setAttribute('transform', 'translate(0 ' + rounded(depth) + ')')
      setOpacity(row.recess, .19 + .77 * inset + hover)
      setOpacity(row.shade, .007 + .071 * inset + hover)
      setOpacity(row.rim, .62 - .34 * inset)
      setOpacity(row.edge, .30 - .13 * inset)
    }
  }

  function position(track, time) {
    if (track.duration === 0 || time >= track.start + track.duration) return track.to
    const t = Math.max(0, (time - track.start) / track.duration)
    return track.from + (track.to - track.from) * (1 - (1 - t) ** 3)
  }

  function advance(face, time, instant) {
    const pose = {}
    let inMotion = false
    for (const [part, track] of Object.entries(face.tracks)) {
      if (instant) track.duration = 0
      pose[part] = position(track, time)
      if (time < track.start + track.duration) inMotion = true
    }
    drawPose(face.parts, face.intent, pose)
    if (inMotion && !face.frame) face.frame = requestAnimationFrame(stamp => {
      face.frame = 0
      advance(face, stamp, matchMedia('(prefers-reduced-motion: reduce)').matches)
    })
  }

  function move(face, state) {
    face.intent = state
    setIntent(face.parts, state)
    const now = performance.now()
    const instant = matchMedia('(prefers-reduced-motion: reduce)').matches
    const dest = targets(state)
    for (const [part, to] of Object.entries(dest)) {
      const track = face.tracks[part]
      if (track && track.to === to) continue
      const from = track ? position(track, now) : to
      let duration = 110
      if (part === 'key') duration = state.phase === 'down' ? 60 : 105
      if (part === 'thumb') duration = 85
      // A retarget starts at the present subpixel position, including if
      // a held press is reversed before the next paint.
      face.tracks[part] = { from, to, start: now, duration: instant || from === to ? 0 : duration }
    }
    advance(face, now, instant)
  }

  function render(host, input = {}) {
    const face = art.get(host) || createFace(host)
    const { svg, get } = face
    const effect = Object.hasOwn(effects, input.effect) ? input.effect : 'motionExtraction'
    const config = effects[effect]
    const value = Number.isFinite(input.value) ? Math.max(config.min, Math.min(config.max, Math.round(input.value))) : config.defaultValue
    const platform = input.platform === 'desktop' ? 'desktop' : 'web'
    const exportState = platform === 'desktop' && Object.hasOwn(desktopAction, input.exportState) ? input.exportState : 'idle'
    setAction(svg, platform, exportState)
    const accent = getComputedStyle(host).getPropertyValue('--accent').trim()
    if (face.accent !== accent) { tint(svg, accent); face.accent = accent }
    if (face.effect !== effect) {
      get('part-parameter').innerHTML = inscription(config.label, 18, 167, 13)
      get('part-scale').innerHTML = makeScale(config, effect)
    }
    if (face.effect !== effect || face.value !== value) {
      get('part-readout').innerHTML = inscription(config.format(value), 246, 167, 12, 'end')
    }
    const phase = Object.hasOwn(keyDepth, input.keyPhase) ? input.keyPhase
      : input.pressed ? 'down' : input.hover === 'download' ? 'proud' : 'flush'
    move(face, { effect, value, phase, hover: input.hover, armed: input.armedItem, dragging: Boolean(input.dragging) })
    svg.dataset.effect = face.effect = effect
    face.value = value
    svg.dataset.value = String(value)
    return svg
  }

  function file(host) {
    const { svg, effect, value } = art.get(host) || (render(host), art.get(host))
    const copy = svg.cloneNode(true)
    setAction(copy, svg.dataset.platform, 'idle')
    const parts = bindParts(copy)
    const settled = { effect, value, phase: 'flush', dragging: false }
    setIntent(parts, settled)
    drawPose(parts, settled, targets(settled))
    // The saved file has physical dimensions and descriptive accessibility.
    copy.removeAttribute('style')
    copy.removeAttribute('aria-hidden')
    copy.removeAttribute('focusable')
    copy.setAttribute('role', 'img')
    copy.querySelector('title').textContent = effects[effect].name + ', ' + effects[effect].label + ', ' + effects[effect].format(value)
    const source = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(copy)
    const filename = 'dmosh-control-' + effect + '-' + value + (svg.dataset.platform === 'desktop' ? '-desktop' : '') + '.svg'
    return { blob: new Blob([source], { type: 'image/svg+xml;charset=utf-8' }), filename }
  }

  function save(host) {
    const { blob, filename } = file(host)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    try { a.click() } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500) }
    return a.download
  }

  window.DmoshFace = { effects, layout, render, file, save }
})()
