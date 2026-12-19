#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Genera assets/hwm.js: i venti orizzontali di HWM14 (Horizontal Wind Model
2014, Naval Research Laboratory; Drob et al. 2015, Earth and Space Science
2, 301-319) che il sito usa sopra l'ultimo livello di pressione dei dati
meteorologici, nella simulazione con gli anni precedenti (assets/storico.js).
E' il corrispondente per il vento di NRLMSIS 2.1, che il sito usa per la
densita' (calcolo/genera_msis.py).

Il browser non puo' far girare HWM14, quindi qui lo si tabula una volta:
vento verso est (u) e verso nord (v), in m/s arrotondati all'unita', da 16
a 60 km ogni 2 km, per latitudini da -90 a +90 ogni 10 gradi, longitudini
da -180 a +150 ogni 30 gradi e il giorno 15 di ogni mese. In stratosfera la
longitudine conta (onde planetarie stazionarie: fino a 20-40 m/s di scarto
dalla media zonale in inverno), l'ora locale molto meno (maree: mediana
3 m/s): si fa la media su quattro ore locali, 0, 6, 12 e 18. Tempo
geomagnetico quieto (ap < 0: niente termine di disturbo, che sotto i 100 km
non conta comunque).

Nel browser il vento si usa solo per la FORMA del profilo, ancorata al
vento osservato all'ultimo livello: u(z) = u_oss(cima) + u_hwm(z) - u_hwm(cima).

La tabella e' un Int8Array (m/s, fra -127 e 127) in base64, indice
((((lat*NLON + lon)*12 + mese)*NALT + quota)*2 + c), c = 0 per u, 1 per v.

Serve il codice di HWM14 con i suoi coefficienti (licenza Apache 2.0):
    git clone https://github.com/space-physics/hwm14
e gfortran (apt install gfortran).

Uso:  python3 calcolo/genera_hwm.py --hwm percorso/hwm14
"""
import argparse, base64, os, subprocess, sys, tempfile

ALT = list(range(16, 61, 2))          # km
LAT = list(range(-90, 91, 10))        # gradi
LON = list(range(-180, 151, 30))      # gradi
DOY = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349]   # il 15 di ogni mese
LT = [0, 6, 12, 18]                   # ore locali della media

DRIVER = """
program tabula
  implicit none
  integer :: i, j, m, k, h, iyd
  real(4) :: sec, alt, glat, glon, stl, ap(2), w(2), su, sv
  integer, parameter :: alts(%(na)d) = (/ %(alt)s /)
  integer, parameter :: lats(%(nl)d) = (/ %(lat)s /)
  integer, parameter :: lons(%(no)d) = (/ %(lon)s /)
  integer, parameter :: doys(12) = (/ %(doy)s /)
  integer, parameter :: lts(%(nt)d) = (/ %(lt)s /)
  ap = (/ -1.0, -1.0 /)
  do i = 1, %(nl)d
    do j = 1, %(no)d
      do m = 1, 12
        do k = 1, %(na)d
          su = 0.0; sv = 0.0
          do h = 1, %(nt)d
            alt = real(alts(k)); glat = real(lats(i)); glon = real(lons(j))
            stl = real(lts(h))
            sec = mod((stl - glon/15.0 + 48.0)*3600.0, 86400.0)
            iyd = 26000 + doys(m)
            call hwm14(iyd, sec, alt, glat, glon, stl, 150.0, 150.0, ap, w)
            sv = sv + w(1); su = su + w(2)
          end do
          write(*, '(2F9.3)') su/%(nt)d, sv/%(nt)d
        end do
      end do
    end do
  end do
end program tabula
"""


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--hwm", required=True, help="cartella di space-physics/hwm14 (src/ e data/)")
    a = ap.parse_args()
    src = os.path.join(a.hwm, "src", "hwm14.f90")
    dati = os.path.join(a.hwm, "data")
    if not os.path.exists(src) or not os.path.exists(os.path.join(dati, "hwm123114.bin")):
        sys.exit(f"Mancano {src} o {dati}/hwm123114.bin")
    lista = lambda v: ", ".join(str(x) for x in v)
    with tempfile.TemporaryDirectory() as tmp:
        drv = os.path.join(tmp, "tabula.f90")
        with open(drv, "w") as f:
            f.write(DRIVER % {"na": len(ALT), "alt": lista(ALT), "nl": len(LAT), "lat": lista(LAT),
                              "no": len(LON), "lon": lista(LON), "doy": lista(DOY),
                              "nt": len(LT), "lt": lista(LT)})
        exe = os.path.join(tmp, "tabula")
        subprocess.run(["gfortran", "-O2", "-ffree-line-length-none", src, drv, "-o", exe],
                       check=True, cwd=tmp)
        out = subprocess.run([exe], check=True, capture_output=True, text=True,
                             env=dict(os.environ, HWMPATH=dati), cwd=tmp).stdout.split()
    vals = [float(x) for x in out]
    attesi = len(LAT)*len(LON)*12*len(ALT)*2
    if len(vals) != attesi: sys.exit(f"{len(vals)} valori invece di {attesi}")
    mx = max(abs(x) for x in vals)
    if mx > 127: sys.exit(f"vento fino a {mx:.0f} m/s: non entra in un Int8")
    raw = bytes((round(x) & 0xFF) for x in vals)
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "hwm.js")
    with open(out, "w") as f:
        f.write("/* HWM14 tabulato da calcolo/genera_hwm.py: NON modificare a mano.\n"
                "   Vento verso est (u) e verso nord (v) in m/s, media su 4 ore locali, tempo quieto.\n"
                "   Int8 in base64, indice ((((lat*NLON + lon)*12 + mese)*NALT + quota)*2 + c), c: 0 = u, 1 = v. */\n")
        f.write('window.COMETA_HWM = {"alt_km":[%s],"lat":[%s],"lon":[%s],"uv":"%s"};\n'
                % (",".join(map(str, ALT)), ",".join(map(str, LAT)), ",".join(map(str, LON)),
                   base64.b64encode(raw).decode()))
    print(f"scritto {os.path.normpath(out)}: {len(vals)} valori, |vento| massimo {mx:.0f} m/s")


if __name__ == "__main__":
    main()
