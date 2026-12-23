const width = 1000
const height = 700

const shore = 'M-10 624 C79 608 132 619 183 634 S286 656 363 645 C437 635 482 653 563 653 C653 653 728 623 783 622 C865 620 919 640 1010 622'
const coastRoad = 'M-20 590 C55 583 100 607 146 605 C216 601 258 619 312 622 S420 617 471 620 C551 637 617 630 685 613 S779 594 833 595 C914 596 962 608 1020 586'
const northRoad = 'M-20 109 C41 90 50 77 103 69 S204 66 254 67 C365 73 410 52 481 52 C545 50 569 71 641 65 C710 58 729 42 801 41 C884 40 907 63 1020 44'

const forestShapes = [
  'M-12 115 C45 84 129 98 169 120 C218 147 158 201 178 238 C213 296 180 325 144 357 C101 397 71 379 16 431 L-20 430Z',
  'M278 107 C359 75 468 73 527 99 C580 122 535 171 498 183 C461 195 398 173 361 188 C289 210 238 128 278 107Z',
  'M110 269 C162 230 207 230 268 246 C309 257 348 281 343 317 C340 344 300 350 267 364 C208 385 202 430 149 423 C107 415 80 298 110 269Z',
  'M345 250 C380 202 450 206 501 211 C562 218 581 238 598 268 C611 295 559 314 535 316 C506 321 501 288 470 281 C410 268 391 313 357 309 C336 307 321 280 345 250Z',
  'M697 85 C770 27 849 45 899 77 C945 109 969 96 1010 77 L1010 246 C972 254 930 235 895 229 C838 219 814 251 768 229 C727 210 720 174 741 157 C771 133 686 118 697 85Z',
  'M516 308 C552 279 586 281 615 290 C647 300 674 317 671 341 C665 365 618 378 587 385 C549 393 528 382 507 359 C489 345 493 324 516 308Z',
  'M696 304 C715 264 766 228 813 250 C850 268 886 249 934 272 C964 286 986 284 1012 280 L1012 430 C956 437 943 412 906 414 C862 414 846 419 804 387 C767 358 667 365 696 304Z',
  'M-9 432 C53 391 87 398 111 424 C134 449 107 479 92 509 C74 549 36 565 -12 563Z',
  'M194 527 C217 501 240 495 268 508 C286 516 297 536 278 553 C251 574 239 595 199 579 C175 568 171 550 194 527Z',
  'M404 403 C426 383 451 375 476 385 C507 395 502 421 487 443 C472 464 428 477 406 456 C389 441 383 426 404 403Z',
  'M509 545 C538 525 580 520 610 532 C642 544 644 566 625 585 C606 605 579 615 540 608 C506 601 475 575 509 545Z',
  'M701 439 C739 410 766 420 799 442 C816 453 832 462 824 481 C818 497 793 499 760 489 C728 479 719 495 694 483 C674 474 681 455 701 439Z',
  'M909 441 C943 418 971 429 1010 422 L1010 561 C978 567 949 562 933 544 C916 525 887 517 885 487 C882 467 891 451 909 441Z',
]

const walks = [
  'M640 65 C635 101 625 128 592 151 C545 186 552 220 583 247 C623 280 651 291 644 331 C634 373 577 367 542 406 C499 453 455 503 411 506 C359 509 333 462 290 443 C237 420 197 442 174 478 C147 520 143 565 131 605',
  'M602 144 C572 130 558 139 526 147 C489 157 463 146 445 151 C412 162 411 193 381 205 C343 219 322 180 286 164 C259 153 236 156 214 174 C192 192 199 224 218 238 C256 265 322 241 359 238 C398 235 406 260 450 258 C481 257 502 244 541 245 L583 247',
  'M610 135 C649 117 691 118 721 135 C761 152 755 193 730 215 C704 236 661 231 646 260 C635 282 657 308 644 331',
  'M174 478 C209 496 234 514 284 526 C334 538 372 549 417 547 C473 544 477 504 505 485 C549 453 602 473 629 492 C664 514 670 544 710 558 C755 573 795 548 834 556 C870 562 898 580 921 571 C943 561 939 528 912 501 C892 483 894 458 901 433 C911 397 888 380 844 373 C801 366 767 336 739 309 C714 285 685 287 646 300',
  'M542 406 C568 393 585 392 608 399 C646 411 675 417 713 400 C747 386 767 361 782 347',
  'M629 492 C651 469 670 459 700 462 C733 467 744 496 775 505 C817 516 850 496 888 504 L912 501',
  'M411 506 C413 467 392 440 376 417 C357 388 357 365 382 346 C413 323 440 338 459 356 C476 374 489 399 512 437',
  'M376 417 C352 407 333 409 315 417 C299 424 288 433 277 439',
  'M284 526 C292 551 326 562 347 556 C381 546 394 535 411 506',
]

const groves = [
  [61, 183, 107, 102], [43, 329, 100, 115], [136, 285, 68, 55], [240, 303, 71, 54],
  [347, 132, 73, 43], [468, 111, 77, 36], [421, 250, 72, 32], [568, 280, 48, 44],
  [802, 107, 72, 60], [946, 119, 118, 69], [916, 188, 86, 33], [824, 294, 85, 39],
  [949, 339, 78, 67], [955, 467, 70, 55], [45, 481, 70, 73], [209, 537, 42, 30],
  [410, 419, 35, 32], [569, 566, 61, 26], [745, 461, 47, 32], [927, 525, 47, 35],
]

function paint(context: CanvasRenderingContext2D, path: string, color: string | CanvasGradient) {
  context.fillStyle = color
  context.fill(new Path2D(path))
}

function stroke(context: CanvasRenderingContext2D, path: Path2D, color: string, lineWidth: number) {
  context.strokeStyle = color
  context.lineWidth = lineWidth
  context.stroke(path)
}

function drawContours(context: CanvasRenderingContext2D) {
  const hills = [[100, 222, 105, 147], [317, 193, 122, 92], [868, 180, 155, 119], [73, 469, 106, 87], [910, 389, 113, 117], [450, 340, 124, 97]]
  context.strokeStyle = 'rgba(110, 130, 88, .16)'
  context.lineWidth = 1
  for (const [centerX, centerY, radiusX, radiusY] of hills) {
    for (let ring = 0; ring < 9; ring += 1) {
      const scale = 0.34 + ring * 0.115
      context.beginPath()
      for (let vertex = 0; vertex < 64; vertex += 1) {
        const angle = vertex * Math.PI / 32
        const warp = 1 + Math.sin(angle * 3 + centerX) * 0.1 + Math.cos(angle * 2 + centerY) * 0.14
        const x = centerX + Math.cos(angle) * radiusX * scale * warp
        const y = centerY + Math.sin(angle) * radiusY * scale * warp
        if (vertex === 0) context.moveTo(x, y)
        else context.lineTo(x, y)
      }
      context.closePath()
      context.stroke()
    }
  }
}

function drawTrees(context: CanvasRenderingContext2D) {
  const canopy = ['#a5ba8e', '#93ad82', '#adc399', '#b9cba4']
  let seed = 18951
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  for (const [centerX, centerY, radiusX, radiusY] of groves) {
    const treeCount = Math.ceil((radiusX + radiusY) * 0.27)
    for (let tree = 0; tree < treeCount; tree += 1) {
      const angle = random() * Math.PI * 2
      const radius = Math.sqrt(random())
      const x = centerX + Math.cos(angle) * radius * radiusX
      const y = centerY + Math.sin(angle) * radius * radiusY
      const size = 1.1 + random() * 3
      context.fillStyle = '#8aa17635'
      context.beginPath()
      context.ellipse(x + size * 0.6, y + size * 0.7, size * 1.14, size * 0.86, 0, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = canopy[Math.floor(random() * canopy.length)]
      context.beginPath()
      context.arc(x, y, size, 0, Math.PI * 2)
      context.fill()
    }
  }
}

function drawPond(context: CanvasRenderingContext2D) {
  const pond = new Path2D('M570 414 C581 406 598 413 608 411 C619 408 632 412 634 423 C636 434 625 436 613 441 C602 446 584 446 575 441 C566 436 560 423 570 414Z')
  stroke(context, pond, '#c8d2a8', 10)
  stroke(context, pond, '#eef3d9', 5)
  const water = context.createLinearGradient(571, 409, 632, 448)
  water.addColorStop(0, '#bedad5')
  water.addColorStop(1, '#a4c8c3')
  context.fillStyle = water
  context.fill(pond)
  stroke(context, new Path2D('M579 427 C588 420 601 429 610 423 M594 437 C599 437 608 434 615 433'), '#deece280', 1.3)
}

export function drawParkMap(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext('2d')
  if (!context) return

  context.save()
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
  context.clearRect(0, 0, width, height)
  context.lineCap = 'round'
  context.lineJoin = 'round'

  const sea = context.createLinearGradient(0, 610, 0, 700)
  sea.addColorStop(0, '#d5e5e0')
  sea.addColorStop(1, '#a9ccce')
  context.fillStyle = sea
  context.fillRect(0, 0, width, height)

  const land = new Path2D(`${shore} L1010 -10 L-10 -10Z`)
  context.save()
  context.clip(land)
  const soil = context.createLinearGradient(40, 0, 930, 590)
  soil.addColorStop(0, '#e3e8c9')
  soil.addColorStop(0.46, '#edf0d6')
  soil.addColorStop(1, '#e5ebce')
  context.fillStyle = soil
  context.fillRect(0, 0, width, height)

  paint(context, 'M74 398 C174 338 225 392 313 377 C435 351 504 362 560 408 C604 442 627 453 702 445 C819 433 891 484 922 612 C785 614 723 611 646 631 C540 664 480 643 368 647 C283 649 161 630 62 594 C43 544 30 451 74 398Z', '#f0f0d8')
  paint(context, 'M160 167 C211 101 295 109 331 135 C390 175 436 139 487 148 C550 153 550 214 525 239 C477 273 431 243 366 267 C283 299 219 272 190 242 C172 224 153 207 160 167Z', '#eff0d9')
  forestShapes.forEach((shape, index) => paint(context, shape, index % 3 === 0 ? '#cfddba' : '#d5e1bd'))
  drawContours(context)
  drawTrees(context)
  drawPond(context)

  for (const walk of walks) {
    const path = new Path2D(walk)
    stroke(context, path, '#b09e7770', 9)
    stroke(context, path, '#f8f3df', 6.6)
    stroke(context, path, '#fcf8e7', 2)
  }

  for (const road of [northRoad, coastRoad]) {
    const path = new Path2D(road)
    stroke(context, path, '#b4a88580', 14)
    stroke(context, path, '#faf3df', 10.5)
    context.setLineDash([7, 7])
    stroke(context, path, '#c9b9938c', 1)
    context.setLineDash([])
  }

  context.restore()
  stroke(context, new Path2D(shore), '#f5edce', 4)
  stroke(context, new Path2D('M-10 642 C77 625 132 642 180 651 S292 673 359 665 C446 651 495 673 563 674 C660 673 729 646 787 644 C861 643 942 659 1010 646'), '#daebe7', 1.2)
  stroke(context, new Path2D('M10 674 C72 662 120 665 155 670 M226 684 C284 690 315 687 376 682 M630 692 C671 683 716 677 750 675 M822 671 C889 668 931 680 1000 671'), '#d6e8e594', 1.2)
  context.restore()
}
