import { useEffect, useRef } from 'react';
import { still } from './motion.jsx';

// The Vess mark, traced from the artwork. The lines follow the text colour, so it works on dark and on light. The dot
// keeps its own green.
const LINES =
  'M1.7 311.4C-4 309.4 -7.8 304.1 -7.8 298.2C-7.8 297.1 -8.3 296.5 -12.4 293.3C-23.6 284.3 -28.7 278.9 -31.9 272.4C-36.4 263.3 -36.4 254.9 -31.8 245.6C-28.4 238.7 -24.3 234.2 -12.5 224.1C-9.4 221.5 -3.9 216 -3.4 215.2C-2.7 213.9 -4.2 212.2 -10.2 207.5C-28 193.3 -34.3 182.4 -32.2 169C-31.8 166.7 -31.5 165.6 -30.2 162C-27.8 155.6 -21.5 148.5 -9 138.1C-4.7 134.5 -0.6 130.2 -0.6 129.3C-0.6 128.3 -3.2 125.5 -7.2 122.2C-13.7 116.8 -18.3 112.4 -21.3 108.4C-32.6 93.2 -29.5 76.5 -12.7 63.2C-7.4 58.9 -2 58.2 3.5 61.1C8.6 63.7 11.6 70.3 10.2 75.9C9.3 79.8 8 81.6 3.1 85.9C0.9 87.8 -0.2 89.3 0 90.1C0.3 91.2 5.1 96.1 10.2 100.4C17 106.1 19.5 108.6 22.2 112.6C28.4 121.6 29.4 130.5 25.1 140.6C23 145.4 17.3 151.9 8.4 159.4C3.3 163.7 2.8 164.2 0.1 166.7C-2.9 169.6 -4.6 171.9 -4.6 173C-4.6 175.3 -0.9 179.1 7.3 185.7C18.1 194.3 21.5 198.7 24.2 207.5C25.5 211.4 25 219.4 23.3 223.5C20 231.1 15.5 236.6 5.4 245C-3.1 252.1 -7.3 256.6 -7.3 258.6C-7.3 260.8 -4.2 264.1 5.4 271.8C11.3 276.5 15.3 280.9 17.6 285.1C23.3 295.9 19.8 308.4 10.3 311.4C7.7 312.2 4 312.2 1.7 311.4ZM105 33C94.3 32.3 81.8 26 73.2 17.1C65.5 9.1 68.3 -3.1 78.5 -6.2C83.6 -7.8 88.1 -6.5 93.2 -2C105.6 9 114.5 8 124.6 -5.5C129.6 -12.1 132.2 -15 136.2 -18.2C144.4 -24.9 151.7 -27.8 160.5 -27.8C165.5 -27.8 168.2 -27.2 173.8 -25.2C175.3 -24.6 177.4 -23.5 178.6 -22.7C179.2 -22.3 179.7 -22 179.8 -22C180 -22 181.1 -21.2 182.4 -20.2C187 -16.8 191.6 -11.9 195.7 -6.1C199.8 -0.4 205.4 3.7 209.1 3.7C211.4 3.7 214.3 2.2 217.2 -0.6C219.3 -2.7 220.1 -3.6 223.1 -7.9C231 -19.1 239.2 -25.4 250.1 -28.2C253.7 -29.1 262.1 -29.2 265.4 -28.3C276.6 -25.2 284.7 -19.3 293.2 -8C303.5 5.6 310.2 5.6 320.1 -8.2C323.2 -12.7 324 -13.6 327.2 -16.8C335 -24.7 343.6 -28.8 352.3 -28.8C362.2 -28.8 368.9 -24 370 -16.2C371.3 -6.8 363 1.1 353.7 -0.8C351 -1.3 347 1.8 343.1 7.4C332.6 22.5 320.7 29.9 306.8 29.8C293.4 29.8 282.1 23.1 271.4 9C260.9 -4.9 254.6 -4.7 244.4 10C224.4 38.7 193.9 38.6 172.9 9.6C163.6 -3.3 157.6 -3.2 147.6 10.2C137.9 23.2 129.1 29.6 117.2 32.2C115.2 32.7 109.5 33.3 108.2 33.2C108 33.2 106.6 33.1 105 33ZM-129.1 32C-140.8 30.7 -151.2 23.2 -161.7 8.3C-163.6 5.6 -167.5 1.9 -169.5 0.8C-174.8 -2 -179.5 0.6 -186.8 10.2C-193.4 19 -201.5 25.7 -208.6 28.4C-209.6 28.7 -210.8 29.2 -211.3 29.4C-215.5 31 -225.6 31.5 -230 30.3C-241.8 27.1 -250.5 20.3 -258.6 8.4C-262.6 2.4 -266.8 -1.3 -270.1 -1.7C-273.8 -2.1 -278.4 1.4 -284.8 9.4C-296.9 24.4 -309.9 31 -325.7 30C-334.2 29.4 -343.8 25.6 -351.4 19.7C-361.3 12 -364.1 6.6 -362.1 -0.5C-360 -7.7 -352.9 -11.8 -345.6 -10.1C-343.1 -9.5 -341.3 -8.4 -338.4 -5.7C-328.9 3 -321.9 4.6 -314.3 -0.2C-311.4 -2.1 -309.8 -3.7 -304.5 -10.4C-283.4 -36.8 -254.6 -35.6 -235.9 -7.6C-229.5 1.9 -223.8 5.1 -218.1 2.3C-214.6 0.5 -212.6 -1.5 -207.4 -8.4C-200 -18.3 -191.2 -24.5 -180.9 -27.2C-175 -28.7 -164.3 -27.8 -159.6 -25.2C-159.4 -25.1 -158.6 -24.7 -157.8 -24.4C-151 -21.3 -144.2 -15.1 -137.7 -5.9C-130.4 4.3 -125.1 6.7 -118.8 2.5C-115.8 0.6 -114.8 -0.5 -108.7 -8.3C-104.8 -13.4 -96.2 -20.4 -92.2 -21.9C-91.8 -22.1 -90.6 -22.6 -89.7 -23C-82.6 -25.9 -72.7 -25.6 -67.2 -22.4C-59.7 -17.9 -58.4 -7.1 -64.7 -0.8C-67.9 2.3 -71.7 3.6 -76.7 3C-79.5 2.7 -79.5 2.7 -81 3.5C-83 4.6 -86.8 8.4 -89.8 12.4C-100.5 26.8 -114.1 33.6 -129.1 32ZM1.7 -60.6C-4 -62.6 -7.8 -67.9 -7.8 -73.8C-7.8 -74.9 -8.3 -75.5 -12.4 -78.7C-23.6 -87.7 -28.7 -93.1 -31.9 -99.6C-36.4 -108.7 -36.4 -117.1 -31.8 -126.4C-28.4 -133.3 -24.3 -137.9 -12.5 -147.9C-9.4 -150.5 -3.9 -156 -3.4 -156.8C-2.7 -158.1 -4.2 -159.8 -10.2 -164.5C-28 -178.7 -34.3 -189.6 -32.2 -203C-31.8 -205.3 -31.5 -206.4 -30.2 -210C-27.8 -216.4 -21.5 -223.5 -9 -233.9C-4.7 -237.5 -0.6 -241.8 -0.6 -242.7C-0.6 -243.7 -3.2 -246.5 -7.2 -249.8C-13.7 -255.2 -18.3 -259.6 -21.3 -263.6C-32.6 -278.8 -29.5 -295.5 -12.7 -308.8C-7.4 -313.1 -2 -313.8 3.5 -310.9C8.6 -308.3 11.6 -301.7 10.2 -296.1C9.2 -292.1 8 -290.4 3.1 -286.1C0.9 -284.2 -0.2 -282.7 0 -281.9C0.3 -280.8 5.3 -275.7 10.2 -271.6C16.8 -266.1 19.5 -263.4 22.2 -259.4C28.4 -250.4 29.4 -241.5 25.1 -231.4C23 -226.6 17.3 -220.1 8.4 -212.6C3.3 -208.3 2.8 -207.8 0.1 -205.3C-2.9 -202.4 -4.6 -200.1 -4.6 -199C-4.6 -196.7 -0.9 -192.9 7.3 -186.3C18.1 -177.7 21.5 -173.3 24.2 -164.5C25.5 -160.6 25 -152.6 23.3 -148.5C20 -140.9 15.5 -135.4 5.4 -127C-3.1 -119.9 -7.3 -115.4 -7.3 -113.4C-7.3 -111.2 -4.2 -107.9 5.4 -100.2C11.3 -95.5 15.3 -91.1 17.6 -86.9C23.3 -76.1 19.8 -63.6 10.3 -60.6C7.7 -59.8 4 -59.8 1.7 -60.6Z';

// The middle line of each arm in that artwork: a nearly straight line with a repeating wave on it (three sines and
// cosines). Moving the wave along the line makes it flow, and after one whole wave it is the artwork again.
const ARMS = [
  {
    name: 'left',
    ends: [-346.6, -74.6],
    period: 98.52,
    rest: [2.86, 0.0094],
    wave: [-16.85, -1.69, 0.37, 0.36, -0.84, -0.44],
  },
  {
    name: 'right',
    ends: [83.9, 355.0],
    period: 98.22,
    rest: [4.96, -0.0184],
    wave: [11.45, 12.38, -0.22, 0.04, -0.83, 0.48],
  },
  {
    name: 'top',
    ends: [-299.6, -74.0],
    period: 85.11,
    rest: [-11.71, -0.0398],
    wave: [12.2, 8.69, 0.34, 0.5, 0.0, 0.27],
  },
  {
    name: 'bottom',
    ends: [73.7, 297.5],
    period: 85.28,
    rest: [3.0, -0.0397],
    wave: [-1.35, -14.83, -0.45, 0.49, -0.02, 0.31],
  },
];
const STROKE = 27.2;
const SPEED = 0.34; // waves a second
function arm({ name, ends: [from, to], period, rest, wave }, moved) {
  // The water runs from left to right, and up.
  const shift = name === 'left' || name === 'right' ? moved : -moved;
  let d = '';
  for (let i = 0; i <= 44; i++) {
    const u = from + ((to - from) * i) / 44,
      angle = 2 * Math.PI * (u / period - shift);
    let v = rest[0] + rest[1] * u;
    for (let h = 1; h <= 3; h++)
      v += wave[2 * h - 2] * Math.sin(h * angle) + wave[2 * h - 1] * Math.cos(h * angle);
    const [x, y] = name === 'left' || name === 'right' ? [u, v] : [v, u];
    d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  return d;
}

// Still by default. The waves flow slowly while the logo is pointed at, and run out to rest after that.
function flow(svg) {
  const paths = svg.querySelectorAll('.flow path');
  let at = 0,
    speed = 0,
    on = false,
    frame = 0,
    before = 0,
    end = null;
  const draw = () => paths.forEach((path, i) => path.setAttribute('d', arm(ARMS[i], at % 1)));
  function step(now) {
    const dt = Math.min(0.05, (now - before) / 1000);
    before = now;
    if (on) {
      speed += (SPEED - speed) * (1 - Math.exp(-dt / 0.45));
      at += speed * dt;
    } else {
      // From the speed it has now to standing still, exactly where a wave is whole again.
      end.time += dt;
      const x = Math.min(1, end.time / end.length);
      const was = at;
      at =
        end.from +
        end.speed * end.length * (x - 2 * x ** 2 + x ** 3) +
        (end.to - end.from) * (3 * x ** 2 - 2 * x ** 3);
      if (dt) speed = (at - was) / dt;
      if (x === 1) {
        at = speed = frame = 0;
        svg.classList.remove('flowing');
        return;
      }
    }
    draw();
    frame = requestAnimationFrame(step);
  }
  return {
    start() {
      if (on || still()) return;
      // Pointed at again while it was coming to rest: pick up from there.
      on = true;
      if (frame) return;
      before = performance.now();
      draw();
      svg.classList.add('flowing');
      frame = requestAnimationFrame(step);
    },
    stop() {
      if (!on) return;
      on = false;
      const to = Math.ceil(at + speed * 0.8),
        length = Math.min((2 * (to - at)) / Math.max(speed, 0.01), 3.2);
      end = { from: at, to, speed, length, time: 0 };
    },
    clear: () => cancelAnimationFrame(frame),
  };
}

export default function Logo({ size = 34 }) {
  const ref = useRef(null);
  useEffect(() => {
    const target = ref.current.closest('a') || ref.current,
      waves = flow(ref.current);
    target.addEventListener('pointerenter', waves.start);
    target.addEventListener('pointerleave', waves.stop);
    return () => {
      target.removeEventListener('pointerenter', waves.start);
      target.removeEventListener('pointerleave', waves.stop);
      waves.clear();
    };
  }, []);
  return (
    <svg ref={ref} className="mark" width={size} height={size} viewBox="-376 -376 752 752" aria-hidden="true">
      <path className="rest" d={LINES} />
      <g className="flow" strokeWidth={STROKE}>
        {ARMS.map((a) => (
          <path key={a.name} />
        ))}
      </g>
      <circle r="22.6" />
    </svg>
  );
}
