import React from 'react';

export default function BrandLogo({ size = 48 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="brand-logo"
    >
      {/* Speech bubble outline in dusty rose / soft beige */}
      <path
        d="M10 14C10 9.58 13.58 6 18 6H50C54.42 6 58 9.58 58 14V38C58 42.42 54.42 46 50 46H26L14 56V46H18C13.58 46 10 42.42 10 38V14Z"
        fill="#DEC9BC"
        stroke="#BA8F88"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      {/* Eye inside the speech bubble */}
      <path
        d="M17 26C21 19 27 16 34 16C41 16 47 19 51 26C47 33 41 36 34 36C27 36 21 33 17 26Z"
        fill="#DFB9AB"
        stroke="#1F1F1F"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      {/* Iris in sage teal and pupil in dark charcoal */}
      <circle cx="34" cy="26" r="6" fill="#99ACAD" stroke="#1F1F1F" strokeWidth="2.5" />
      <circle cx="34" cy="26" r="2.6" fill="#1F1F1F" />
    </svg>
  );
}
