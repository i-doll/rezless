import {tableSortControls} from '@githubnext/projections-sdk/kit'
import type {Entity} from '@githubnext/projections-sdk/kit'
import {ContentView, DataTable, EmptyDomain, useTableProps} from '@githubnext/projections-sdk/kit/react'
import type {DataTableColumn, RendererProps, ViewOptions} from '@githubnext/projections-sdk/kit/react'

const columns: DataTableColumn<Entity>[] = [
  {id: 'function', label: 'Function', value: entity => entity.label, font: 'code'},
  {
    id: 'module',
    label: 'Implemented in',
    value: entity => (typeof entity.data?.module === 'string' ? entity.data.module : 'stub'),
    font: entity => (typeof entity.data?.module === 'string' ? 'code' : 'text'),
  },
  {id: 'status', label: 'Status', value: entity => entity.data?.status as string},
  {id: 'returns', label: 'Returns', value: entity => entity.data?.returnType as string, font: 'code'},
  {id: 'delay', label: 'Delay (s)', value: entity => entity.data?.delay as number, sort: 'number'},
]

export const options: ViewOptions = {
  scope: {layout: 'fold'},
  controls: tableSortControls({columns, changesFirstDefault: true}),
  nouns: {function: {singular: 'function', plural: 'functions'}},
}

export function View(props: RendererProps) {
  const table = useTableProps(props)
  if (!props.model.entities.length) return <EmptyDomain>This extraction has no LSL functions.</EmptyDomain>
  return (
    <ContentView>
      <DataTable {...table} label="LSL functions" noun="functions" columns={columns} rows={props.model.entities} />
    </ContentView>
  )
}
