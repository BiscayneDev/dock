"use client"
import {useEffect,useState} from "react"
export function useTinkerEnabled(){
  const [enabled,setEnabled]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    fetch("/tinker?access=1",{signal:controller.signal,cache:"no-store"})
      .then(r=>setEnabled(r.status===204)).catch(()=>{})
    return ()=>controller.abort()
  },[])
  return enabled
}

