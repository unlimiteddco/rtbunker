import { createWorkflow, WorkflowResponse } from '@medusajs/framework/workflows-sdk'

import { recordRedsysResultStep, type RecordRedsysResultInput } from './steps/record-redsys-result'

/** Guarda en la sesión de pago el resultado (ya verificado) de Redsys. */
export const recordRedsysResultWorkflow = createWorkflow(
  'record-redsys-result',
  function (input: RecordRedsysResultInput) {
    const result = recordRedsysResultStep(input)
    return new WorkflowResponse(result)
  },
)
