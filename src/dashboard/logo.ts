/**
 * The crew mark (docs/brand/avatar.svg), served at `/static/crew.svg` as the
 * dashboard's favicon and header logo. Kept in a module, like the stylesheet,
 * so `crew serve` needs no asset path; a test keeps it equal to the brand file.
 */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-label="crew: six dots forming a letter c, one of them amber">
  <rect width="256" height="256" rx="56" fill="#10213A"/>
  <g fill="#3FC1AE">
    <circle cx="117" cy="57" r="18"/>
    <circle cx="64" cy="95" r="18"/>
    <circle cx="64" cy="161" r="18"/>
    <circle cx="117" cy="199" r="18"/>
    <circle cx="179" cy="179" r="18"/>
  </g>
  <!-- The amber teammate is the human: the one who merges. -->
  <circle cx="179" cy="77" r="18" fill="#F5A245"/>
</svg>
`;

