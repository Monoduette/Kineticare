'use client'

import Image, { type ImageProps } from 'next/image'

import { watchImageGatewayError } from './image-gateway-error'

// A Next 16.4.6 az onError prop láttán már hidratáláskor újra beállítja a
// src-t. A ref sikeres betöltésnél érintetlenül hagyja a böngésző kérését.
export function StorefrontImage({ alt, ...props }: ImageProps) {
  return <Image {...props} alt={alt} ref={props.unoptimized ? undefined : watchImageGatewayError} />
}
