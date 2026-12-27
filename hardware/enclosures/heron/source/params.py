"""Every size of HERON-1, in millimetres. Change a number here and run all.sh.

Marks:  MEASURED  the maker's published size, or a fit the owner's test prints confirmed
        ASSUMED   typical for the part, not checked against the owner's: use the gauge or a caliper first
"""
import math

# ---- the phone: OnePlus 7 Pro, portrait --------------------------------------------------------------------------
PH_W, PH_H, PH_T, PH_G = 75.9, 162.6, 8.8, 206.0        # MEASURED (GSMArena), grams
PH_CLR = 0.4
PH_R = 10.5                             # ASSUMED corner radius

# ---- motors and servos -------------------------------------------------------------------------------------------
NEMA, NEMA_L, NEMA_G = 42.3, 40.0, 280.0                # ASSUMED 17HS4401 class: 40 long, 0.40 Nm, 1.7 A
NEMA_NM, NEMA_SHAFT, NEMA_BOSS, NEMA_HOLES = 0.40, 24.0, 22.0, 31.0
MG_L, MG_W, MG_CASE, MG_TOP = 40.7, 19.7, 36.5, 42.9    # MG996R. MEASURED outside; ASSUMED case height without spline
MG_TAB0, MG_TAB1, MG_TABL = 26.5, 29.0, 54.5            # ASSUMED ears: from the bottom, and over their length
MG_AX, MG_HX, MG_HY, MG_G, MG_NM = 10.15, 24.75, 5.0, 55.0, 0.92        # ASSUMED axis off centre, holes; torque at 5 V
SG_L, SG_W, SG_CASE, SG_TOP = 22.8, 12.2, 22.5, 30.0    # MG90S. ASSUMED
SG_TAB0, SG_TAB1, SG_TABL = 16.0, 18.5, 32.4
SG_AX, SG_HX, SG_G, SG_NM = 5.3, 13.9, 14.0, 0.18

# ---- bought ------------------------------------------------------------------------------------------------------
B68 = (30.0, 42.0, 7.0)                 # 6806-2RS, MEASURED
B60 = (8.0, 22.0, 7.0)                  # 608-2RS, MEASURED
FIT = 0.10                              # added to a bearing seat's diameter
PUL_R, PUL_FL = 16 * 2 / (2 * math.pi), 8.0     # GT2 16 teeth: pitch radius; ASSUMED flange radius
BELT_W, BELT_T, BELT_PITCH = 6.0, 1.38, 1.0     # GT2-6: width, thickness, pitch line over a smooth drum
INS_D, INS_L, M3, M3_HEAD = 4.0, 6.0, 3.4, 6.4  # heat-set insert hole, as in the terminal
M8 = 8.2

# ---- the neck ----------------------------------------------------------------------------------------------------
L1, L2 = 150.0, 130.0                   # shoulder to elbow, elbow to wrist
DRUM = 37.2                             # the three big drums: 7.5 to 1 from a 16 tooth pulley
DRUM_FL = 39.0
RATIO = (DRUM + BELT_PITCH) / PUL_R
TEND = 25.0                             # the two tendon drums inside the lower link, 1 to 1
TEND_FL = 26.8
HALF, RIM, W1 = 30.5, 2.4, 14.0         # lower link: half height, edge wall, half width
SKIN = 3.0
IN1 = 5.5                               # half of the room between its bosses
W2, T2 = 15.0, 5.0                      # upper link: inside half width, plate
MID = 21.5                              # centre plane of the two big neck drums
CK0, CK1 = 28.5, 34.5                   # cheek plates
MOT = 56.0                              # motor axis under the shoulder
SLOT = 3.0                              # belt tension travel, each way
TIE_R, TIE_RHO = 5.0, 50.0              # stop bars: radius, distance from the shoulder
CK_R = 57.5

ROLL_PLATE = SG_CASE - SG_TAB1 + 0.3     # the roll servo's case ends just behind its bearing

# ---- limits, degrees. Link angles from straight up, + is forward ------------------------------------------------
A1 = (-30.0, 45.0)
A2 = (-23.0, 120.0)
FOLD = (-15.0, 145.0)                   # elbow: upper link against the lower one
YAW = (-110.0, 110.0)
HYAW = (-80.0, 80.0)
ROLL = (-90.0, 90.0)
REST = (A2[1] - FOLD[1], A2[1])         # where the neck settles with no power

# ---- the base ----------------------------------------------------------------------------------------------------
BR, BW = 84.0, 3.0                      # radius, wall
FLOOR = 4.0
DECK0 = FLOOR + 1.0 + NEMA_L            # underside of the motor deck
DECK1 = DECK0 + 4.0
RING1 = DECK0 + NEMA_SHAFT + 4.0        # the base's top: the yaw motor's shaft ends under it
RING0 = RING1 - 3.0
RING_R = 55.5                           # its opening
TURN_R, TURN1 = 54.0, RING1 + 1.0       # turntable
TURN0 = TURN1 - 4.5
YMID = DECK0 + 14.0                     # yaw belt's centre
YMOT = 54.0                             # yaw motor from the axis
SPIN = 20.0                             # bore for the cables
POST_R = 75.5
BEADS, BEAD_R = 13, 64.0
YAW_A = 3.5 * 360 / BEADS               # the yaw motor stands between two lights, on the robot's left
HS = TURN1 + 82.0                       # shoulder over the desk
FOOT_Y = -82.0                          # the cheeks' foot, from the shoulder
DESK = 45.0                             # thickest desk the clamp takes

# ---- the head ----------------------------------------------------------------------------------------------------
YAW_X = -8.0                            # yaw axis behind the wrist
GLASS = 56.0                            # yaw axis to the glass
ROLL_Z = 84.0                           # wrist to the roll axis, which is the phone's middle
YS_Z = 26.0                             # yaw servo's bottom over the wrist
HWALL, HSKIN, LIP = 2.4, 2.0, 2.5
HX, HY = PH_W / 2 + PH_CLR, PH_H / 2 + PH_CLR           # half pocket
HO, VO = HX + HWALL, HY + HWALL                         # half outside
HR = 14.0
BACK = -12.0                            # lower back of the head, from the glass
HUMP, HUMP_T = -26.0, 2.5               # the hump behind the upper half
HUMP_X, HUMP_Y0, HUMP_Y1 = 38.1, -24.0, 74.0
EAR_Y, EAR_Z = 47.0, -17.0
CHIN = 14.0
ATLAS_L, ATLAS_R = (21.0, 27.0), (24.5, 32.5)           # its arms: robot's left, right

# ---- the key lip: five of the owner's Drinkey Blue switches, the terminal's own socket, caps and beads -----------
OPENING, PLATE_T, ENTRY, SEAT, PIN_DROP = 13.80, 1.50, 0.20, 12.0, 8.3  # MEASURED fit (tegdif/SWITCH_SPEC.md); last ASSUMED
KEY, CAP_GAP = 17.0, 1.2
KEYS = ["6-m2", "7-m1", "0-0", "1-1", "2-2"]            # the terminal's one-stroke caps, left to right for the viewer
LIP_X, LIP_X1, LIP_Y, LIP_H, LIP_ROOF = 98.5, 118.0, 54.0, 27.0, 3.5
INK_W, INK_D = 0.84, 0.60
LED_PCB, LED_WIN, LED_SKIN, LED_FL, LED_H = 11.0, 6.2, 1.6, 0.8, 3.0
LED_POCKET = LED_PCB + 0.5
LONG, SHORT = (40, 115 + 30, 220, 320), (0, 70, 125, 180, 270)          # the base's posts, degrees round it
NOD = (-25.0, 100.0)                    # the nod servo: the head's pitch plus the upper link's angle
TIPPED = (15.0, -20.0, 35.0)            # tipped more than the first, the head may turn only from the second to the third (right .. left): its back would touch the fork

KEEP = 68.0                             # no point of the head's outline closer than this to the shoulder axle, where it is within 62 of the neck's middle
FLOOR_KEEP = 5.0                        # nor closer than this to the desk


def turn_range(tip): return HYAW if abs(tip) <= TIPPED[0] else TIPPED[1:]
