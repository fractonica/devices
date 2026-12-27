"""Every size of TERMINAL-1, in millimetres. Change a number here and run build.py.

Marks:  MEASURED  confirmed by the owner's test prints (the Drinkey Blue fit) or by the maker's published size
        ASSUMED   no drawing was available: check with the fit gauge or a caliper before the long prints
"""

# ---- iPhone 7 -------------------------------------------------------------------------------------------------
# It lies in landscape, home button on the right: its left side (volume) faces the keys, its right side (power) up.
PH_L, PH_W, PH_T = 138.3, 67.1, 7.1     # MEASURED (Apple's published size)
PH_CLR = 0.3                            # air per side in the pocket
PH_POCKET_R = 8.0                       # smaller than the phone's own corner, so it can never bind
ACT_L, ACT_W = 103.94, 58.44            # 1334 x 750 at 326 ppi, centred on the glass
HOME_IN = 8.9                           # ASSUMED home button centre from the bottom end
CAM_IN = 8.3                            # ASSUMED earpiece / front camera line from the top end
RCAM_IN = 11.5                          # ASSUMED rear camera centre from the top end
VOL_UP, VOL_DN = 34.0, 46.0             # ASSUMED button centres from the top end
RING, POWER = 22.0, 34.0                # ASSUMED ring switch, power button, from the top end
BTN_W = -3.55                           # buttons are at mid thickness, behind the glass plane

# ---- switch and cap (tegdif/SWITCH_SPEC.md, drinkey-blue-reinforced-r2) -----------------------------------------
OPENING, PLATE_T, LEAD = 13.80, 1.50, 0.20                                      # MEASURED
POST_X, POST_Y, POST_R, POST_FIL = 5.60, 4.10, 0.40, 0.50                       # MEASURED
RISE, REACH, GAP, CROSS, ENTRY = 2.00, 3.85, 1.20, 4.30, 0.20                   # MEASURED
PAD = 2.70
STEM_H = 10.2                           # ASSUMED cross tip above the flange seat at rest (an MX is about this)
STROKE = 4.0                            # ASSUMED
PIN_DROP = 8.3                          # ASSUMED lowest pin under the flange seat

# ---- keys -----------------------------------------------------------------------------------------------------
KEY_W = 27.2                            # 5 wide keys ...
KEY_S = 17.0                            # ... and 8 square ones both make 136 = the phone's length
CAP_GAP = 1.2
CAP_R, CAP_CH = 5.0, 0.8
INK_W, INK_D = 0.84, 0.60               # engraving: two 0.42 lines wide, four 0.15 layers deep
GLYPH_U2, GLYPH_U1 = 2.0, 1.65          # mm per design unit: two-stroke, one-stroke

# ---- deck (the keyboard slab) -----------------------------------------------------------------------------------
DK_HALF = 75.15                         # half width: the phone plus 6 each side
DK_D = 170.0
DK_H = 17.0                             # the upper shell; the tray adds TRAY_H below it
TRAY_H, TRAY_T, BEVEL = 9.0, 2.5, 8.0
WALL, CORNER, EDGE = 2.4, 14.0, 1.2
SEAT = 12.0                             # flange seat below the deck's face: caps float 0.2 over it, and end 1.1 under it
BORDER = 10.0                           # front edge to the first key cell
ROOF = 3.5                              # skin over the rear bay
TILT = 6.0                              # typing angle, from the rear foot

# ---- pod (the screen) ------------------------------------------------------------------------------------------
DIAL_R = 40.85                          # half the pod's height, and the dial round the home button
SKIN = 2.0                              # over the glass
SPLIT = -7.6                            # face | back
BACK = -14.6                            # the pod's rear face
BACK_T = 2.2
LEAN = 50.0                             # screen to deck; LEAN + TILT to the table
POD_Y, POD_Z = 129.0, 2.5               # the pod's lower rear edge over the deck

# ---- the lights over the top keys ------------------------------------------------------------------------------
LED_PCB = 11.0                          # the owner's round WS2812B boards
LED_H = 3.0                             # ASSUMED board and LED together (such boards are 2.7 to 3.0)
LED_WIN, LED_SKIN, LED_FL = 6.2, 1.6, 0.8       # the hole in the deck, the skin round it, the bead's flange
LED_POCKET = LED_PCB + 0.5

# ---- the moon: a 1.28 inch round GC9A01 module, 240 x 240 -------------------------------------------------------
LCD_AA = 32.4                           # MEASURED (maker's drawing) the picture
LCD_W, LCD_L, LCD_T = 38.0, 45.5, 4.5   # the usual 7-pin module (AZ-Delivery's data): a disc with a tab for the header
LCD_TAB = 24.0                          # ASSUMED room for the tab's width
MOON_R, MOON_GAP, MOON_A = 27.0, 1.5, 60.0      # its size, the slit to the dial, where on its orbit it stands
MOON_UP = 5.4                           # the picture sits this far above the disc's middle, which makes the rim a crescent
MOON_SKIN = 1.6
MOON_T = 4.5                            # the arm, behind the pod's back

# ---- hardware -------------------------------------------------------------------------------------------------
INS_D, INS_L = 4.0, 6.0                 # M3 heat-set insert, as in the thumper case
M3 = 3.4
AXLE = 2.0                              # hole for a 1.75 filament pin
CABLE = 3.4                             # Lightning cable, with a little air

# ---- derived --------------------------------------------------------------------------------------------------
HX = PH_L / 2 - HOME_IN                 # home button = the dial's centre
PX, PV = PH_L / 2 + PH_CLR, PH_W / 2 + PH_CLR      # half pocket
ROWS_WIDE = [BORDER + KEY_S / 2 + KEY_S * r for r in range(5)]      # front to back
ROW_TOP = BORDER + KEY_S * 5.5
WELL_Y0, WELL_Y1 = BORDER - 0.6, BORDER + 6 * KEY_S + 0.6
WELL_X = 2.5 * KEY_W + 0.6
PLATE_Y1 = WELL_Y1 + 6.9
LED_Y = WELL_Y1 + 6.9                   # the lights' line, between the well and the pod
